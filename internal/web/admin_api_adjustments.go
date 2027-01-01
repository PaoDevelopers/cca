package web

import (
	"log/slog"
	"net/http"

	"github.com/PaoDevelopers/cca/internal/db"
)

// A requirements adjustment says that one student is held to something
// other than their grade's requirements, and why. What that does to
// their standing is decided in internal/db/schemas/0011 and 0013; the
// two writes here are separate for the reason 0018 gives.
//
// The notes can hold medical or family reasons. They are read back
// through the administrator's student list alone, and are not logged.

func (app *Server) apiStudentsAdjust(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	id := r.PathValue("id")

	// A pointer, so that a body forgetting the tick is refused rather
	// than read as clearing it, which deletes the notes.
	body, err := decodeBody[struct {
		Adjusted *bool  `json:"adjusted"`
		Notes    string `json:"notes"`
	}](w, r)
	if err != nil || body.Adjusted == nil {
		app.apiBadRequest(r, w, `expected {"adjusted": true, "notes": "..."}`, err)

		return
	}

	if err := app.queries.SetRequirementAdjustment(ctx, db.SetRequirementAdjustmentParams{
		PStudentID: id,
		PAdjusted:  *body.Adjusted,
		PNotes:     body.Notes,
	}); err != nil {
		app.apiDBError(r, w, err, slog.String("student_id", id))

		return
	}

	app.logInfo(r, logMsgAdminStudentsAdjust,
		slog.String("admin_username", aui.Username), slog.String("student_id", id),
		slog.Bool("adjusted", *body.Adjusted))
	app.announceAdjustment(id)
	w.WriteHeader(http.StatusNoContent)
}

func (app *Server) apiStudentsManualOK(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	ctx, cancel := writeCtx(r.Context())
	defer cancel()

	id := r.PathValue("id")

	body, err := decodeBody[struct {
		Notes string `json:"notes"`
	}](w, r)
	if err != nil {
		app.apiBadRequest(r, w, `expected {"notes": "..."}`, err)

		return
	}

	if err := app.queries.ApproveRequirementAdjustment(ctx, db.ApproveRequirementAdjustmentParams{
		PStudentID: id,
		PNotes:     body.Notes,
	}); err != nil {
		app.apiDBError(r, w, err, slog.String("student_id", id))

		return
	}

	app.logInfo(r, logMsgAdminStudentsManualOK,
		slog.String("admin_username", aui.Username), slog.String("student_id", id))
	app.announceAdjustment(id)
	w.WriteHeader(http.StatusNoContent)
}

// Administrators re-read the list, and the one student whose page says
// whether they are adjusted re-reads that.
func (app *Server) announceAdjustment(studentID string) {
	app.wsHub.BroadcastToStudentsAndAdmins([]string{studentID}, WSMessage("invalidate_students"))
}
