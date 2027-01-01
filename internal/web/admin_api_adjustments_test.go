package web //nolint:testpackage

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// Clearing the tick deletes the notes, so it has to be asked for.
func TestAdjustingMustStateTheTick(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name string
		body string
		want int
	}{
		{"ticked", `{"adjusted": true, "notes": "One activity."}`, http.StatusNoContent},
		{"cleared", `{"adjusted": false}`, http.StatusNoContent},
		{"tick left out", `{"notes": "One activity."}`, http.StatusBadRequest},
		{"misspelled field", `{"adjusted": true, "note": "One activity."}`, http.StatusBadRequest},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			rec := httptest.NewRecorder()
			testServer(nil).apiStudentsAdjust(rec, httptest.NewRequestWithContext(t.Context(),
				http.MethodPut, "/admin/api/students/s1/adjustment", strings.NewReader(tt.body)),
				&UserInfoAdmin{Username: "admin"})

			if rec.Code != tt.want {
				t.Errorf("status = %d, want %d (body %q)", rec.Code, tt.want, rec.Body.String())
			}
		})
	}
}

func TestAdjustingAnUnknownStudentIsNotFound(t *testing.T) {
	t.Parallel()

	app := testServer(&pgconn.PgError{Code: "P0002", Message: "student not found among {s9}"})

	for body, handler := range map[string]func(http.ResponseWriter, *http.Request, *UserInfoAdmin){
		`{"adjusted": true, "notes": ""}`: app.apiStudentsAdjust,
		`{"notes": ""}`:                   app.apiStudentsManualOK,
	} {
		rec := httptest.NewRecorder()
		handler(rec, httptest.NewRequestWithContext(t.Context(),
			http.MethodPost, "/", strings.NewReader(body)), &UserInfoAdmin{Username: "admin"})

		if rec.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want %d", body, rec.Code, http.StatusNotFound)
		}
	}
}
