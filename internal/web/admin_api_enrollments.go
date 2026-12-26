package web

import (
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/PaoDevelopers/cca/internal/db"
)

// Administrators act on one course's enrollments at a time, because
// that is the unit the database can judge and lock as a whole. A
// request naming several courses would be several intentions wearing
// one name, and its partial failure would have nowhere honest to be
// reported.
//
// The three operations differ in exactly what they can break:
//
//	place    every negotiable rule, per student
//	policy   nothing; the label and the lock are no rule's input
//	remove   nothing; removal is monotone
//
// so only the first takes an accept list. None of
// them opens a transaction here: each database function locks its
// course, then its students, in the one global order, so concurrent
// administrators queue rather than deadlock.

func (app *Server) apiEnrollmentsList(w http.ResponseWriter, r *http.Request, _ *UserInfoAdmin) {
	ctx, cancel := readCtx(r.Context())
	defer cancel()

	enrollments, err := app.queries.GetEnrollments(ctx)
	if err != nil {
		app.apiDBError(r, w, err)

		return
	}

	app.writeJSON(r, w, enrollments)
}

// The import rows set aside to decide later. Resuming sends them back
// through the import, so this lists them in its row shape.
func (app *Server) apiEnrollmentsPending(w http.ResponseWriter, r *http.Request, _ *UserInfoAdmin) {
	ctx, cancel := readCtx(r.Context())
	defer cancel()

	pending, err := app.queries.GetPendingEnrollments(ctx)
	if err != nil {
		app.apiDBError(r, w, err)

		return
	}

	app.writeJSON(r, w, pending)
}

// Throws one file's draft away. Nothing it holds is enrolled, so
// nothing else moves.
func (app *Server) apiEnrollmentsPendingDiscard(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	body, err := decodeBody[struct {
		Source string `json:"source"`
	}](w, r)
	if err != nil || body.Source == "" {
		app.apiBadRequest(r, w, `expected {"source": "..."}`, err)

		return
	}

	if err := app.queries.DeletePendingSource(ctx, body.Source); err != nil {
		app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	app.logInfo(r, logMsgAdminEnrollmentsPendingDiscard,
		slog.String("admin_username", aui.Username), slog.String("source", body.Source))
	app.wsHub.BroadcastToStudentsAndAdmins(nil, WSMessage("invalidate_enrollments"))
	w.WriteHeader(http.StatusNoContent)
}

// placementInput is shared by place and policy: both name a course, a
// set of students, and the policy the resulting enrollments carry.
type placementInput struct {
	CourseID   string               `json:"course_id"`
	StudentIDs []string             `json:"student_ids"`
	Policy     *db.EnrollmentPolicy `json:"policy"`

	// Omitted, a new enrollment is droppable and an existing one keeps
	// what it has.
	StudentDroppable *bool `json:"student_droppable"`

	Accept        []string `json:"accept"`
	RaiseCapacity bool     `json:"raise_capacity"`
}

func nullEnrollmentPolicy(p *db.EnrollmentPolicy) db.NullEnrollmentPolicy {
	if p == nil {
		return db.NullEnrollmentPolicy{EnrollmentPolicy: "", Valid: false}
	}

	return db.NullEnrollmentPolicy{EnrollmentPolicy: *p, Valid: true}
}

func nullBool(b *bool) pgtype.Bool {
	if b == nil {
		return pgtype.Bool{Bool: false, Valid: false}
	}

	return pgtype.Bool{Bool: *b, Valid: true}
}

func (in placementInput) validate() string {
	if in.CourseID == "" {
		return "course_id must not be empty"
	}

	if len(in.StudentIDs) == 0 {
		return "student_ids must not be empty"
	}

	return ""
}

func (app *Server) apiEnrollmentsPlace(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	in, err := decodeBody[placementInput](w, r)
	if err != nil {
		app.apiBadRequest(r, w,
			`expected {"course_id": "...", "student_ids": [...], "policy": "Admin added", "student_droppable": bool}`, err)

		return
	}

	if message := in.validate(); message != "" {
		app.apiBadRequest(r, w, message, nil)

		return
	}

	var raiseStudents []string
	if in.RaiseCapacity {
		raiseStudents = in.StudentIDs
	}

	// Deliberately not sorted or deduplicated. Students compete for
	// the same seats and can clash with each other, so the batch is
	// ordered and earlier elements win; reordering it would change
	// which students get in when the course fills mid-batch.
	if err := app.queries.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
		PCourseID:              in.CourseID,
		PStudentIds:            in.StudentIDs,
		PPolicy:                nullEnrollmentPolicy(in.Policy),
		PAccept:                in.Accept,
		PRaiseCapacityStudents: raiseStudents,
		PStudentDroppable:      nullBool(in.StudentDroppable),
	}); err != nil {
		app.apiDBError(r, w, err, slog.String("course_id", in.CourseID), slog.Int("student_count", len(in.StudentIDs)))

		return
	}

	app.logInfo(r, logMsgAdminEnrollmentsPlace,
		slog.String("admin_username", aui.Username),
		slog.String("course_id", in.CourseID),
		slog.Any("student_ids", in.StudentIDs),
		slog.Any("policy", in.Policy),
		slog.Any("student_droppable", in.StudentDroppable),
		slog.Bool("raise_capacity", in.RaiseCapacity),
		slog.Int("accepted", len(in.Accept)))
	app.wsHub.BroadcastToStudentsAndAdmins(in.StudentIDs, WSMessage("invalidate_enrollments"))

	if in.RaiseCapacity {
		app.wsHub.Broadcast(WSMessage("invalidate_courses"))
	} else {
		app.broadcastCourseCounts([]string{in.CourseID})
	}

	w.WriteHeader(http.StatusNoContent)
}

// Re-label, lock or unlock existing enrollments without disturbing
// their seats.
func (app *Server) apiEnrollmentsPolicy(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	in, err := decodeBody[placementInput](w, r)
	if err != nil {
		app.apiBadRequest(r, w,
			`expected {"course_id": "...", "student_ids": [...], "policy": "Pre-coded", "student_droppable": bool}`, err)

		return
	}

	if message := in.validate(); message != "" {
		app.apiBadRequest(r, w, message, nil)

		return
	}

	if in.Policy == nil && in.StudentDroppable == nil {
		app.apiBadRequest(r, w, "policy or student_droppable must be given", nil)

		return
	}

	if err := app.queries.SetEnrollmentPolicy(ctx, db.SetEnrollmentPolicyParams{
		PCourseID:         in.CourseID,
		PStudentIds:       in.StudentIDs,
		PPolicy:           nullEnrollmentPolicy(in.Policy),
		PStudentDroppable: nullBool(in.StudentDroppable),
	}); err != nil {
		app.apiDBError(r, w, err, slog.String("course_id", in.CourseID), slog.Int("student_count", len(in.StudentIDs)))

		return
	}

	app.logInfo(r, logMsgAdminEnrollmentsPlace,
		slog.String("admin_username", aui.Username),
		slog.String("course_id", in.CourseID),
		slog.Any("student_ids", in.StudentIDs),
		slog.Any("policy", in.Policy),
		slog.Any("student_droppable", in.StudentDroppable))
	app.wsHub.BroadcastToStudentsAndAdmins(in.StudentIDs, WSMessage("invalidate_enrollments"))
	w.WriteHeader(http.StatusNoContent)
}

// Removal is monotone: it can only shrink the violation set, so there
// is nothing to accept and nothing to re-judge. The droppability bit
// binds students, not administrators, so a forced placement comes out
// here like any other.
func (app *Server) apiEnrollmentsRemove(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	body, err := decodeBody[struct {
		CourseID   string   `json:"course_id"`
		StudentIDs []string `json:"student_ids"`
	}](w, r)
	if err != nil || body.CourseID == "" || len(body.StudentIDs) == 0 {
		app.apiBadRequest(r, w, `expected {"course_id": "...", "student_ids": [...]}`, err)

		return
	}

	if err := app.queries.RemoveEnrollments(ctx, db.RemoveEnrollmentsParams{
		PCourseID:   body.CourseID,
		PStudentIds: body.StudentIDs,
	}); err != nil {
		app.apiDBErrorDeleting(r, w, err, slog.String("course_id", body.CourseID), slog.Int("student_count", len(body.StudentIDs)))

		return
	}

	app.logInfo(r, logMsgAdminEnrollmentsRemove,
		slog.String("admin_username", aui.Username),
		slog.String("course_id", body.CourseID),
		slog.Any("student_ids", body.StudentIDs))
	app.wsHub.BroadcastToStudentsAndAdmins(body.StudentIDs, WSMessage("invalidate_enrollments"))
	app.broadcastCourseCounts([]string{body.CourseID})
	w.WriteHeader(http.StatusNoContent)
}
