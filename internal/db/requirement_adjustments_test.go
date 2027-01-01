package db_test

import (
	"context"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/PaoDevelopers/cca/internal/db"
)

// Requirements adjustments: staff record that a student is held to
// something other than their grade's requirements, and sign it off by
// hand. The sign-off is about the activities the student had at the
// time, so it lapses when the student changes them.

// seedAdjustments: s1 holds SPORT1 and meets the grade's one
// requirement; s2 holds nothing and does not. The window is open.
func seedAdjustments(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	exec(t, pool, `INSERT INTO categories (id, name) VALUES ('SPORT', 'Sports'), ('ART', 'Art');
		INSERT INTO grades (id, name, opens_at, min_distinct_categories, sort_order)
			VALUES ('Y9', 'Year 9', now() - interval '1 hour', 1, 1);
		INSERT INTO periods (id, name, sort_order) VALUES
			('MON1', 'Monday', 1), ('TUE1', 'Tuesday', 2), ('WED1', 'Wednesday', 3);
		INSERT INTO students (id, name, grade_id, legal_sex) VALUES
			('s1', 'Student One', 'Y9', 'F'), ('s2', 'Student Two', 'Y9', 'M');
		INSERT INTO courses (id, name, description, max_students, invite_only,
				teacher, teacher_email, location, term, cost, category_id) VALUES
			('SPORT1', 'Sport', '', 10, FALSE, '', '', '', '', '', 'SPORT'),
			('ART1', 'Art', '', 10, FALSE, '', '', '', '', '', 'ART'),
			('ART2', 'More art', '', 10, FALSE, '', '', '', '', '', 'ART'),
			('FULL', 'Full', '', 0, FALSE, '', '', '', '', '', 'ART');
		INSERT INTO course_periods (course_id, period_id) VALUES
			('SPORT1', 'MON1'), ('ART1', 'TUE1'), ('ART2', 'WED1'), ('FULL', 'WED1');
		INSERT INTO enrollments (student_id, course_id, policy)
			VALUES ('s1', 'SPORT1', 'Own pick');
		INSERT INTO grade_requirement_groups (grade_id, min_period_count) VALUES ('Y9', 1);
		INSERT INTO grade_requirement_group_categories (requirement_category_id, category_id)
			SELECT id, 'SPORT' FROM grade_requirement_groups`)
}

func adjust(t *testing.T, q *db.Queries, student string, adjusted bool, notes string) {
	t.Helper()

	if err := q.SetRequirementAdjustment(context.Background(), db.SetRequirementAdjustmentParams{
		PStudentID: student, PAdjusted: adjusted, PNotes: notes,
	}); err != nil {
		t.Fatalf("set adjustment of %s: %v", student, err)
	}
}

func approve(t *testing.T, q *db.Queries, student string, notes string) {
	t.Helper()

	if err := q.ApproveRequirementAdjustment(context.Background(),
		db.ApproveRequirementAdjustmentParams{PStudentID: student, PNotes: notes}); err != nil {
		t.Fatalf("approve %s: %v", student, err)
	}
}

func wantStatus(t *testing.T, q *db.Queries, student string, want db.RequirementStatus) {
	t.Helper()

	status, err := q.GetStudentStatusByID(context.Background(), student)
	if err != nil {
		t.Fatalf("status of %s: %v", student, err)
	}

	if status.RequirementStatus != want {
		t.Fatalf("%s is %q, want %q", student, status.RequirementStatus, want)
	}
}

// adjustmentOf reads what the administrator's list carries.
func adjustmentOf(t *testing.T, q *db.Queries, student string) (bool, string) {
	t.Helper()

	rows, err := q.GetAdminStudents(context.Background())
	if err != nil {
		t.Fatalf("GetAdminStudents: %v", err)
	}

	for _, row := range rows {
		if row.ID == student {
			return row.RequirementsAdjusted, row.RequirementNotes
		}
	}

	t.Fatalf("student %s missing", student)

	return false, ""
}

func TestRequirementStatusWithoutAnAdjustment(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	wantStatus(t, q, "s1", db.RequirementStatusOK)
	wantStatus(t, q, "s2", db.RequirementStatusUnsatisfied)

	// Both halves count: the groups are met, the category spread is not.
	exec(t, pool, `UPDATE grades SET min_distinct_categories = 2`)
	wantStatus(t, q, "s1", db.RequirementStatusUnsatisfied)

	// A grade that requires nothing is satisfied by anyone.
	exec(t, pool, `UPDATE grades SET min_distinct_categories = 0;
		DELETE FROM grade_requirement_groups`)
	wantStatus(t, q, "s2", db.RequirementStatusOK)

	// The listing and the single read are one definition.
	rows, err := q.GetStudentStatus(context.Background())
	if err != nil || len(rows) != 2 {
		t.Fatalf("GetStudentStatus: %v (%d)", err, len(rows))
	}

	for _, row := range rows {
		if row.RequirementStatus != db.RequirementStatusOK {
			t.Errorf("%s is %q in the listing", row.StudentID, row.RequirementStatus)
		}
	}
}

func TestAnAdjustedStudentIsNeitherOKNorUnsatisfied(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	// s1 meets the ordinary requirements and s2 does not; once
	// adjusted, neither is judged by them.
	for _, student := range []string{"s1", "s2"} {
		adjust(t, q, student, true, "One activity only.\nOn crutches.")
		wantStatus(t, q, student, db.RequirementStatusVerify)
		approve(t, q, student, "One activity only.\nOn crutches.")
		wantStatus(t, q, student, db.RequirementStatusManualOK)
	}

	if adjusted, notes := adjustmentOf(t, q, "s2"); !adjusted || notes != "One activity only.\nOn crutches." {
		t.Fatalf("adjustment = %v %q", adjusted, notes)
	}

	// Editing the notes is not a second look at the activities, so it
	// neither withdraws a sign-off nor gives one.
	adjust(t, q, "s2", true, "Reworded.")
	wantStatus(t, q, "s2", db.RequirementStatusManualOK)

	if _, notes := adjustmentOf(t, q, "s2"); notes != "Reworded." {
		t.Fatalf("notes = %q", notes)
	}

	// Clearing the tick returns the student to the ordinary rules, and
	// ticking it again does not bring the old sign-off or notes back.
	adjust(t, q, "s2", false, "ignored")
	wantStatus(t, q, "s2", db.RequirementStatusUnsatisfied)

	if adjusted, notes := adjustmentOf(t, q, "s2"); adjusted || notes != "" {
		t.Fatalf("after clearing: %v %q", adjusted, notes)
	}

	adjust(t, q, "s2", true, "")
	wantStatus(t, q, "s2", db.RequirementStatusVerify)
}

// Approving is one act: the tick, the notes on screen and the
// sign-off land together.
func TestApprovingCreatesTheAdjustment(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	approve(t, q, "s2", "Agreed with parents.")
	wantStatus(t, q, "s2", db.RequirementStatusManualOK)

	if adjusted, notes := adjustmentOf(t, q, "s2"); !adjusted || notes != "Agreed with parents." {
		t.Fatalf("adjustment = %v %q", adjusted, notes)
	}
}

func TestAStudentsOwnChangesWithdrawTheManualOK(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	ctx := context.Background()

	for _, step := range []struct {
		name  string
		write func() error
	}{
		{"enroll", func() error {
			return q.SelfEnroll(ctx, db.SelfEnrollParams{PStudentID: "s1", PCourseID: "ART1"})
		}},
		{"swap", func() error {
			return q.SelfSwap(ctx, db.SelfSwapParams{
				PStudentID: "s1", POldCourseIds: []string{"ART1"}, PCourseID: "ART2",
			})
		}},
		{"drop", func() error {
			return q.SelfDrop(ctx, db.SelfDropParams{PStudentID: "s1", PCourseID: "ART2"})
		}},
	} {
		approve(t, q, "s1", "notes")
		approve(t, q, "s2", "notes")

		if err := step.write(); err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}

		wantStatus(t, q, "s1", db.RequirementStatusVerify)
		// Somebody else's change is not theirs.
		wantStatus(t, q, "s2", db.RequirementStatusManualOK)
	}

	// A refused change changed nothing, so the sign-off stands.
	approve(t, q, "s1", "notes")
	expectState(t, q.SelfEnroll(ctx, db.SelfEnrollParams{PStudentID: "s1", PCourseID: "FULL"}), "YKV01")
	wantStatus(t, q, "s1", db.RequirementStatusManualOK)

	// Nor does a change give an unadjusted student an adjustment.
	adjust(t, q, "s1", false, "")

	if err := q.SelfDrop(ctx, db.SelfDropParams{PStudentID: "s1", PCourseID: "SPORT1"}); err != nil {
		t.Fatalf("drop: %v", err)
	}

	wantStatus(t, q, "s1", db.RequirementStatusUnsatisfied)
}

// Staff who place, remove or cancel already know what they did.
func TestStaffChangesLeaveTheManualOKAlone(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	ctx := context.Background()

	approve(t, q, "s1", "notes")

	exec(t, pool, `SELECT place_enrollments('ART1', ARRAY['s1'], 'Admin added', '{}')`)
	wantStatus(t, q, "s1", db.RequirementStatusManualOK)

	exec(t, pool, `SELECT remove_enrollments('ART1', ARRAY['s1'])`)
	wantStatus(t, q, "s1", db.RequirementStatusManualOK)

	if err := q.DeleteCourse(ctx, "SPORT1"); err != nil {
		t.Fatalf("delete course: %v", err)
	}

	wantStatus(t, q, "s1", db.RequirementStatusManualOK)
}

// A new season keeps why a student is adjusted and asks again whether
// what they now do is enough.
func TestClearingEnrollmentsAsksForEveryManualOKAgain(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	approve(t, q, "s1", "Long-term injury.")

	if err := q.DeleteAllEnrollments(context.Background()); err != nil {
		t.Fatalf("clear enrollments: %v", err)
	}

	wantStatus(t, q, "s1", db.RequirementStatusVerify)
	wantStatus(t, q, "s2", db.RequirementStatusUnsatisfied)

	if _, notes := adjustmentOf(t, q, "s1"); notes != "Long-term injury." {
		t.Fatalf("notes = %q; clearing a season must keep them", notes)
	}
}

func TestAdjustmentsBelongToAStudent(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	ctx := context.Background()

	expectState(t, q.SetRequirementAdjustment(ctx, db.SetRequirementAdjustmentParams{
		PStudentID: "nobody", PAdjusted: true, PNotes: "",
	}), "P0002")
	expectState(t, q.ApproveRequirementAdjustment(ctx, db.ApproveRequirementAdjustmentParams{
		PStudentID: "nobody", PNotes: "",
	}), "P0002")

	// Deleting the student takes it along rather than being refused.
	adjust(t, q, "s2", true, "")

	if _, err := q.DeleteStudent(ctx, "s2"); err != nil {
		t.Fatalf("delete student: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM student_requirement_adjustments`); n != 0 {
		t.Fatalf("%d adjustments outlived their student", n)
	}
}

// Both sides take the student's row lock, so a sign-off and a
// student's change are ordered: whichever lands second decides, and
// neither deadlocks the other.
func TestApprovalsAndStudentChangesDoNotDeadlock(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedAdjustments(t, pool)

	ctx := context.Background()

	var wg sync.WaitGroup

	errs := make(chan error, 80)

	wg.Go(func() {
		for range 20 {
			errs <- q.SelfEnroll(ctx, db.SelfEnrollParams{PStudentID: "s1", PCourseID: "ART1"})
			errs <- q.SelfDrop(ctx, db.SelfDropParams{PStudentID: "s1", PCourseID: "ART1"})
		}
	})

	for range 2 {
		wg.Go(func() {
			for range 20 {
				errs <- q.ApproveRequirementAdjustment(ctx,
					db.ApproveRequirementAdjustmentParams{PStudentID: "s1", PNotes: ""})
			}
		})
	}

	wg.Wait()
	close(errs)

	for err := range errs {
		if err != nil {
			t.Errorf("concurrent write: %v", err)
		}
	}

	// With the races over, a change still withdraws it.
	approve(t, q, "s1", "")

	if err := q.SelfDrop(ctx, db.SelfDropParams{PStudentID: "s1", PCourseID: "SPORT1"}); err != nil {
		t.Fatalf("drop: %v", err)
	}

	wantStatus(t, q, "s1", db.RequirementStatusVerify)
}
