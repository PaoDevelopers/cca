package web //nolint:testpackage

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestStudentEnrollmentWritesNotifyTheStudentsOwnSessions(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name   string
		method string
		body   string
	}{
		{"enroll", http.MethodPut, `{"course_id": "BB"}`},
		{"drop", http.MethodDelete, `{"course_id": "BB"}`},
		{"swap", http.MethodPost, `{"course_id": "BB", "replacing": ["CH"]}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			app := testServer(nil)
			student := &UserInfoStudent{ID: "s42"}

			// A second tab belonging to the same student,
			// and an administrator.
			otherSession := newWSClient(app.wsHub, nil, student.ID)
			adminSession := newAdminWSClient(app.wsHub, nil, wsAdminKey("e2e.admin"))
			app.wsHub.register(otherSession)
			app.wsHub.register(adminSession)

			rec := httptest.NewRecorder()
			r := httptest.NewRequestWithContext(
				t.Context(), tt.method, "/student/api/my_enrollments", strings.NewReader(tt.body))

			app.handleStuAPIMyEnrollments(rec, r, student)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d (body %q)", rec.Code, http.StatusOK, rec.Body.String())
			}

			const want = WSMessage("invalidate_enrollments")

			if got := otherSession.takePending(); !slices.Contains(got, want) {
				t.Errorf("the student's other session got %v, want it to contain %q", got, want)
			}

			if got := adminSession.takePending(); !slices.Contains(got, want) {
				t.Errorf("the administrator session got %v, want it to contain %q", got, want)
			}
		})
	}
}

type safeToRetryError struct{}

func (safeToRetryError) Error() string     { return "never sent" }
func (safeToRetryError) SafeToRetry() bool { return true }

func TestOnlyACertainFailureSkipsTheBroadcast(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name    string
		err     error
		nothing bool
	}{
		{"a deadlock the server rolled back", fmt.Errorf("self enroll: %w", &pgconn.PgError{Code: "40P01"}), true},
		{"a refusal by the window gate", &pgconn.PgError{Code: "YKG01"}, true},
		{"a failure before anything was sent", fmt.Errorf("self enroll: %w", safeToRetryError{}), true},
		{"the write ceiling firing mid-statement", fmt.Errorf("self enroll: %w", context.DeadlineExceeded), false},
		{"a read timeout on the connection", &net.OpError{Op: "read", Net: "tcp", Err: os.ErrDeadlineExceeded}, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			if got := writeChangedNothing(tt.err); got != tt.nothing {
				t.Errorf("writeChangedNothing(%v) = %v, want %v", tt.err, got, tt.nothing)
			}
		})
	}
}
