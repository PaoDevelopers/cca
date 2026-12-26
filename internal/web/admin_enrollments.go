package web

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/PaoDevelopers/cca/internal/db"
)

// The enrollment spreadsheet, in and out.
//
// Out it is for a person to read, carrying student names, grades,
// course names, terms and one row per period the course meets in. In,
// only course_id, student_id and (optionally) student_droppable and
// policy decide anything — blank policy defaults to Pre-coded in SQL,
// and a file without student_droppable places droppable rows and leaves
// the lock on existing ones alone. The export shape and
// PowerSchool's XLSX layout (powerschool.go) are both accepted on the
// way back in so export, edit, re-import round-trips cleanly.
//
//nolint:gochecknoglobals
var enrollmentImportColumns = []string{
	"course_id",
	"student_id",
	"student_droppable",
	"policy",
}

// The export's own columns, accepted on the way back in.
//
//nolint:gochecknoglobals
var enrollmentExportColumns = []string{
	"student_id", "student_name", "grade", "legal_sex",
	"course_id", "course_name", "term", "period",
	"student_droppable", "policy",
}

// A minimal pre-coded upload without a policy column; every row
// defaults to Pre-coded in SQL.
//
//nolint:gochecknoglobals
var enrollmentImportColumnsMinimal = []string{
	"course_id",
	"student_id",
}

// A file that labels its rows but says nothing of the lock.
//
//nolint:gochecknoglobals
var enrollmentImportColumnsNoLock = []string{
	"course_id",
	"student_id",
	"policy",
}

// Earlier uploads remain accepted: student_droppable is honoured, the
// retired counts_toward_budget is ignored, and new rows land as
// Pre-coded in SQL.
//
//nolint:gochecknoglobals
var enrollmentImportColumnsLegacy = []string{
	"course_id",
	"student_id",
	"student_droppable",
	"counts_toward_budget",
}

const (
	enrollmentShapeExport = iota + 1
	enrollmentShapePowerSchool
	enrollmentShapeMinimal
	enrollmentShapeLegacy
	enrollmentShapeNoLock
)

func (app *Server) handleAdmEnrollmentsExport(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	app.logRequestStart(r, "handleAdmEnrollmentsExport", slog.String("admin_username", aui.Username))

	if r.Method != http.MethodGet {
		app.apiMethodNotAllowed(r, w, slog.String("admin_username", aui.Username))

		return
	}

	ctx, cancel := readCtx(r.Context())
	defer cancel()

	rows, err := app.queries.GetEnrollmentsExport(ctx)
	if err != nil {
		app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	records := [][]string{enrollmentExportColumns}

	for _, row := range rows {
		records = append(records, []string{
			row.StudentID,
			row.StudentName,
			row.GradeID,
			string(row.LegalSex),
			row.CourseID,
			row.CourseName,
			row.Term,
			row.PeriodID,
			strconv.FormatBool(row.StudentDroppable),
			string(row.Policy),
		})
	}

	if app.writeCSV(w, r, "enrollments.csv", records) {
		app.logInfo(r, logMsgAdminEnrollmentsExport,
			slog.String("admin_username", aui.Username), slog.Int("row_count", len(rows)))
	}
}

type enrollmentRow struct {
	courseID  string
	studentID string
	droppable bool
	policy    db.EnrollmentPolicy
}

// placement groups the rows of an import by course and policy, because
// place_enrollments takes one course and many students: that is the
// unit it can lock and judge as a whole, and the unit whose batch
// order is significant.
type placement struct {
	courseID   string
	studentIDs []string
	droppable  bool
	policy     db.EnrollmentPolicy
}

// parseEnrollmentRows resolves every row's policy cell through SQL
// (blank -> Pre-coded, case-insensitive known labels, anything else
// reported against its row).
func parseEnrollmentRows(ctx context.Context, q *db.Queries, rows [][]string) ([]enrollmentRow, error) {
	if len(rows) == 0 {
		return nil, nil
	}

	raw := make([]string, len(rows))
	for i, row := range rows {
		raw[i] = row[3]
	}

	parsed, err := q.ParseEnrollmentPolicies(ctx, raw)
	if err != nil {
		return nil, fmt.Errorf("parse enrollment policies: %w", err)
	}

	out := make([]enrollmentRow, len(rows))
	for i, row := range rows {
		if parsed[i] == "" {
			return nil, rowError(i, "policy: must be Pre-coded, Own pick, or Admin added")
		}

		droppable, err := parseBoolCell(row[2])
		if err != nil {
			return nil, rowError(i, "student_droppable: "+err.Error())
		}

		out[i] = enrollmentRow{
			courseID:  row[0],
			studentID: row[1],
			droppable: droppable,
			policy:    db.EnrollmentPolicy(parsed[i]),
		}
	}

	return out, nil
}

// groupEnrollmentRows gathers each course's rows, wherever they sit in
// the file, into runs sharing a policy. Order within a course is
// preserved, because placement is an ordered batch: students compete
// for the same seats and earlier rows win when a course fills
// mid-batch. A row repeating an enrollment is skipped.
//
// Groups are then sorted by course id. Each place_enrollments call
// locks its own course, so a transaction making several of them takes
// course locks in the order it makes the calls; one order for every
// such transaction is what stops two concurrent imports deadlocking.
func groupEnrollmentRows(rows []enrollmentRow) []placement {
	var groups []placement

	seen := make(map[importSeat]struct{}, len(rows))
	latest := make(map[string]int)

	for _, row := range rows {
		seat := importSeat{CourseID: row.courseID, StudentID: row.studentID}
		if _, repeat := seen[seat]; repeat {
			continue
		}

		seen[seat] = struct{}{}

		last, started := latest[row.courseID]
		if started && groups[last].droppable == row.droppable && groups[last].policy == row.policy {
			groups[last].studentIDs = append(groups[last].studentIDs, row.studentID)

			continue
		}

		latest[row.courseID] = len(groups)

		groups = append(groups, placement{
			courseID:   row.courseID,
			studentIDs: []string{row.studentID},
			droppable:  row.droppable,
			policy:     row.policy,
		})
	}

	slices.SortStableFunc(groups, func(a, b placement) int {
		switch {
		case a.courseID < b.courseID:
			return -1
		case a.courseID > b.courseID:
			return 1
		default:
			return 0
		}
	})

	return groups
}

// reduceExportRows turns the export's ten columns into the import's
// four, collapsing the rows that describe one enrollment.
//
// The export repeats an enrollment once per period its course meets
// in, and emits one row with an empty period for a course with none,
// so the same (course, student) appears between one and several times.
// They are one enrollment and must be placed once — placing it twice
// is a duplicate key, and an import that fails on a file the export
// produced is not a round trip.
//
// Order is the file's, which matters: placement is an ordered batch,
// and when a course fills mid-batch the earlier rows win. Only the
// first occurrence of a pair is kept, so the position it had in the
// file is the position it keeps.
func reduceExportRows(rows [][]string) [][]string {
	const (
		studentID = 0
		courseID  = 4
		droppable = 8
		policy    = 9
	)

	type pair struct{ course, student string }

	seen := make(map[pair]struct{}, len(rows))
	out := make([][]string, 0, len(rows))

	for _, row := range rows {
		key := pair{course: row[courseID], student: row[studentID]}
		if _, repeat := seen[key]; repeat {
			continue
		}

		seen[key] = struct{}{}

		out = append(out, []string{
			row[courseID],
			row[studentID],
			row[droppable],
			row[policy],
		})
	}

	return out
}

// fillImportRows normalises a shape that leaves out student_droppable
// or policy to the import's four columns: unstated is droppable, and a
// blank policy, which SQL maps to Pre-coded.
func fillImportRows(rows [][]string, shape int) [][]string {
	out := make([][]string, len(rows))

	for i, row := range rows {
		droppable, policy := "true", ""

		switch shape {
		case enrollmentShapeLegacy:
			droppable = row[2]
		case enrollmentShapeNoLock:
			policy = row[2]
		}

		out[i] = []string{row[0], row[1], droppable, policy}
	}

	return out
}

// importSeat names one row of an enrollment file.
type importSeat struct {
	CourseID  string `json:"course_id"`
	StudentID string `json:"student_id"`
}

// importViolation is a violation with the row that raised it. The code
// names the course for every rule but budget, so the course is carried
// alongside rather than parsed back out of it.
type importViolation struct {
	apiViolation

	CourseID string `json:"course_id"`
}

// importCheck is what a dry run found: every rule the file would break,
// and every row naming a student or course that does not exist.
type importCheck struct {
	Violations []importViolation `json:"violations"`
	Unknown    []importSeat      `json:"unknown"`
}

// dropRows removes the rows named "course_id:student_id"; neither id
// may contain ':'.
func dropRows(rows []enrollmentRow, drop []string) []enrollmentRow {
	if len(drop) == 0 {
		return rows
	}

	gone := make(map[string]struct{}, len(drop))
	for _, d := range drop {
		gone[d] = struct{}{}
	}

	return slices.DeleteFunc(rows, func(row enrollmentRow) bool {
		_, ok := gone[row.courseID+":"+row.studentID]

		return ok
	})
}

// formList reads a list field sent as lines, one value per line. A
// field per value would run into the multipart parser's 1000-part
// limit on a large draft. Repeated fields still work.
func formList(fields []string) []string {
	var out []string

	for _, f := range fields {
		for line := range strings.Lines(f) {
			if line = strings.TrimRight(line, "\r\n"); line != "" {
				out = append(out, line)
			}
		}
	}

	return out
}

// setAside picks the rows named in later ("course_id:student_id") out of
// the file, with the policy each states, for pending_enrollments. A
// pair the file repeats is kept once, where it first appears.
func setAside(rows []enrollmentRow, later []string) db.InsertPendingEnrollmentsParams {
	//exhaustruct:ignore
	var out db.InsertPendingEnrollmentsParams

	if len(later) == 0 {
		return out
	}

	wanted := make(map[string]struct{}, len(later))
	for _, l := range later {
		wanted[l] = struct{}{}
	}

	for _, row := range rows {
		key := row.courseID + ":" + row.studentID
		if _, ok := wanted[key]; !ok {
			continue
		}

		delete(wanted, key)

		out.CourseIds = append(out.CourseIds, row.courseID)
		out.StudentIds = append(out.StudentIds, row.studentID)
		out.Droppable = append(out.Droppable, row.droppable)
		out.Policies = append(out.Policies, string(row.policy))
	}

	return out
}

// unknownRows splits off the rows naming a student or course that does
// not exist, which a placement would refuse outright.
func unknownRows(ctx context.Context, qtx *db.Queries, rows []enrollmentRow) ([]enrollmentRow, []importSeat, error) {
	students, err := qtx.GetStudents(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("list students: %w", err)
	}

	courses, err := qtx.GetCourses(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("list courses: %w", err)
	}

	knownStudents := make(map[string]struct{}, len(students))
	for _, s := range students {
		knownStudents[s.ID] = struct{}{}
	}

	knownCourses := make(map[string]struct{}, len(courses))
	for _, c := range courses {
		knownCourses[c.ID] = struct{}{}
	}

	var unknown []importSeat

	rows = slices.DeleteFunc(rows, func(row enrollmentRow) bool {
		_, course := knownCourses[row.courseID]
		_, student := knownStudents[row.studentID]

		if !course || !student {
			unknown = append(unknown, importSeat{CourseID: row.courseID, StudentID: row.studentID})
		}

		return !course || !student
	})

	return rows, unknown, nil
}

// All-or-nothing, like the course import and for the same reason: half
// an allocation is worse than none.
//
// Seven optional form fields make it a draft. check=1 is a dry run that
// reports every conflict instead of stopping at the first; drop names
// rows to leave out; later names rows to leave out for now and keep in
// pending_enrollments, as a draft named by source or else the file's
// name; hold=1 does that with every row drop leaves, for a draft closed
// without deciding, but leaves alone rows another draft holds; accept
// names the violations the administrator chose to keep; raise_capacity
// names "course_id:student_id" rows whose course capacity should be
// raised to fit them. A clean file needs none of them.
//
//nolint:maintidx // one check-or-commit pass over the file; splitting it would scatter the transaction it holds
func (app *Server) handleAdmEnrollmentsImport(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	app.logRequestStart(r, "handleAdmEnrollmentsImport", slog.String("admin_username", aui.Username))

	if r.Method != http.MethodPost {
		app.apiMethodNotAllowed(r, w, slog.String("admin_username", aui.Username))

		return
	}

	rawRows, shape, err := readSpreadsheetUploadAny(w, r,
		enrollmentImportColumns, enrollmentExportColumns, powerSchoolColumns,
		enrollmentImportColumnsMinimal, enrollmentImportColumnsLegacy,
		enrollmentImportColumnsNoLock)
	if err != nil {
		app.spreadsheetUploadError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	// What the file says about enrollments that already exist: only
	// what it states is changed on them.
	statesPolicy, statesLock := true, true

	switch shape {
	case enrollmentShapeExport:
		rawRows = reduceExportRows(rawRows)
	case enrollmentShapePowerSchool:
		statesPolicy, statesLock = false, false

		rawRows, err = powerSchoolImportRows(rawRows, app.config.PowerSchool.CourseID)
		if err != nil {
			app.apiBadRequest(r, w, err.Error(), err, slog.String("admin_username", aui.Username))

			return
		}
	case enrollmentShapeMinimal, enrollmentShapeLegacy, enrollmentShapeNoLock:
		statesPolicy = shape == enrollmentShapeNoLock
		statesLock = shape == enrollmentShapeLegacy
		rawRows = fillImportRows(rawRows, shape)
	}

	check := r.MultipartForm.Value["check"] != nil
	accept := formList(r.MultipartForm.Value["accept"])
	drop := formList(r.MultipartForm.Value["drop"])
	later := formList(r.MultipartForm.Value["later"])
	raiseCapacityList := formList(r.MultipartForm.Value["raise_capacity"])
	hold := r.MultipartForm.Value["hold"] != nil

	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	tx, err := app.pool.Begin(ctx)
	if err != nil {
		app.apiInternalError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	qtx := app.queries.WithTx(tx)

	rows, err := parseEnrollmentRows(ctx, qtx, rawRows)
	if err != nil {
		if errors.Is(err, errBadCell) {
			app.apiBadRequest(r, w, err.Error(), err, slog.String("admin_username", aui.Username))
		} else {
			app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))
		}

		return
	}

	if hold {
		later = nil
		for _, row := range dropRows(slices.Clone(rows), drop) {
			later = append(later, row.courseID+":"+row.studentID)
		}
	}

	// Every pending row the file names is decided by this upload, one
	// way or another — placed, left out, or set aside again — so the
	// file's own rows are what clears them. Cloned: dropRows deletes in
	// place.
	named := slices.Clone(rows)

	pending := setAside(named, later)
	pending.OnlySource = hold

	// What is set aside waits as a draft named after the file. A resumed
	// draft is rebuilt as CSV, whose name the parser reads the format
	// from, so it says its own name in source instead.
	pending.Source = "upload"
	if files := r.MultipartForm.File["spreadsheet"]; len(files) > 0 && files[0].Filename != "" {
		pending.Source = files[0].Filename
	}

	if source := r.MultipartForm.Value["source"]; len(source) > 0 && source[0] != "" {
		pending.Source = source[0]
	}

	rows = dropRows(rows, slices.Concat(drop, later))

	var found importCheck

	if check {
		rows, found.Unknown, err = unknownRows(ctx, qtx, rows)
		if err != nil {
			app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

			return
		}
	}

	groups := groupEnrollmentRows(rows)

	raiseCapacitySet := make(map[string]struct{}, len(raiseCapacityList))
	for _, rc := range raiseCapacityList {
		raiseCapacitySet[rc] = struct{}{}
	}

	// write runs one placement call. Under check, a refusal is
	// recorded and the call retried accepting exactly what it named,
	// so later courses are judged as if every row had been kept: that
	// is what surfaces both sides of a clash, and every row past a
	// course's capacity, in one pass.
	write := func(courseID string, call func(accept []string) error) error {
		if !check {
			return call(accept)
		}

		sp, err := tx.Begin(ctx)
		if err != nil {
			return fmt.Errorf("open savepoint: %w", err)
		}

		err = call(nil)
		if vs := violationsOf(err); vs != nil {
			if err := sp.Rollback(ctx); err != nil {
				return fmt.Errorf("roll back savepoint: %w", err)
			}

			codes := make([]string, len(vs))
			for i, v := range vs {
				codes[i] = v.Code
				found.Violations = append(found.Violations, importViolation{apiViolation: v, CourseID: courseID})
			}

			if sp, err = tx.Begin(ctx); err != nil {
				return fmt.Errorf("reopen savepoint: %w", err)
			}

			err = call(codes)
		}

		if err != nil {
			_ = sp.Rollback(ctx)

			return err
		}

		return sp.Commit(ctx)
	}

	var existing []db.VEnrollment
	if len(rows) > 0 {
		existing, err = qtx.GetEnrollments(ctx)
		if err != nil {
			app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

			return
		}
	}

	type seat struct{ course, student string }

	current := make(map[seat]db.VEnrollment, len(existing))
	for _, e := range existing {
		current[seat{course: e.CourseID, student: e.StudentID}] = e
	}

	students := make(map[string]struct{}, len(rows))
	courses := make([]string, 0, len(groups))
	raisedAny := false

	for _, group := range groups {
		var fresh, repolicy, raiseStudents []string

		for _, id := range group.studentIDs {
			held, already := current[seat{course: group.courseID, student: id}]

			switch {
			case !already:
				fresh = append(fresh, id)
				if _, ok := raiseCapacitySet[group.courseID+":"+id]; ok {
					raiseStudents = append(raiseStudents, id)
				}
			case statesPolicy && held.Policy != group.policy,
				statesLock && held.StudentDroppable != group.droppable:
				repolicy = append(repolicy, id)
			}
		}

		if len(fresh) > 0 {
			if len(raiseStudents) > 0 {
				raisedAny = true
			}

			if err := write(group.courseID, func(accept []string) error {
				return qtx.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
					PCourseID:              group.courseID,
					PStudentIds:            fresh,
					PPolicy:                db.NullEnrollmentPolicy{EnrollmentPolicy: group.policy, Valid: true},
					PAccept:                accept,
					PRaiseCapacityStudents: raiseStudents,
					PStudentDroppable:      pgtype.Bool{Bool: group.droppable, Valid: true},
				})
			}); err != nil {
				app.apiDBError(r, w, err,
					slog.String("admin_username", aui.Username),
					slog.String("course_id", group.courseID))

				return
			}
		}

		// Neither the label nor the lock is any rule's input, so this
		// never needs an accept list.
		if len(repolicy) > 0 {
			if err := qtx.SetEnrollmentPolicy(ctx, db.SetEnrollmentPolicyParams{
				PCourseID:         group.courseID,
				PStudentIds:       repolicy,
				PPolicy:           db.NullEnrollmentPolicy{EnrollmentPolicy: group.policy, Valid: statesPolicy},
				PStudentDroppable: pgtype.Bool{Bool: group.droppable, Valid: statesLock},
			}); err != nil {
				app.apiDBError(r, w, err,
					slog.String("admin_username", aui.Username),
					slog.String("course_id", group.courseID))

				return
			}
		}

		if len(fresh) == 0 && len(repolicy) == 0 {
			continue
		}

		courses = append(courses, group.courseID)

		for _, id := range group.studentIDs {
			students[id] = struct{}{}
		}
	}

	// A dry run never commits; the deferred rollback undoes it.
	if check {
		app.writeJSON(r, w, found, slog.String("admin_username", aui.Username))

		return
	}

	// In the same transaction as the placements: an upload that fails
	// must not lose the rows it was setting aside, nor clear the ones a
	// previous upload set aside.
	//exhaustruct:ignore
	decided := db.DeletePendingEnrollmentsParams{OnlySource: hold, Source: pending.Source}
	for _, row := range named {
		decided.CourseIds = append(decided.CourseIds, row.courseID)
		decided.StudentIds = append(decided.StudentIds, row.studentID)
	}

	if err := qtx.DeletePendingEnrollments(ctx, decided); err != nil {
		app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	if err := qtx.DeleteSettledPending(ctx); err != nil {
		app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	var kept int64

	if len(pending.CourseIds) > 0 {
		if kept, err = qtx.InsertPendingEnrollments(ctx, pending); err != nil {
			app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

			return
		}
	}

	if err := tx.Commit(ctx); err != nil {
		app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	app.logInfo(r, logMsgAdminEnrollmentsImport,
		slog.String("admin_username", aui.Username), slog.Int("row_count", len(rows)),
		slog.Int64("pending_count", kept))
	app.wsHub.BroadcastToStudentsAndAdmins(slices.Collect(maps.Keys(students)),
		WSMessage("invalidate_enrollments"))

	if raisedAny {
		app.wsHub.Broadcast(WSMessage("invalidate_courses"))
	} else {
		app.broadcastCourseCounts(courses)
	}

	if hold || len(later) > 0 {
		app.writeJSON(r, w, struct {
			Kept int64 `json:"kept"`
		}{Kept: kept}, slog.String("admin_username", aui.Username))

		return
	}

	w.WriteHeader(http.StatusNoContent)
}
