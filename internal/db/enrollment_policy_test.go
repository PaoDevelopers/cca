package db_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/PaoDevelopers/cca/internal/db"
)

// set_enrollment_policy: changing the policy label of enrollments
// that already exist, without disturbing the seats.

func setSwimPolicy(q *db.Queries, students []string, policy db.EnrollmentPolicy) error {
	if err := q.SetEnrollmentPolicy(context.Background(), db.SetEnrollmentPolicyParams{
		PCourseID:   "SWIM",
		PStudentIds: students,
		PPolicy:     db.NullEnrollmentPolicy{EnrollmentPolicy: policy, Valid: true},
	}); err != nil {
		return fmt.Errorf("set_enrollment_policy: %w", err)
	}

	return nil
}

func TestSetEnrollmentPolicyRelabelsWithoutMovingSeats(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	if err := q.PlaceEnrollments(context.Background(), db.PlaceEnrollmentsParams{
		PCourseID:   "SWIM",
		PStudentIds: []string{"s1"},
		PPolicy:     db.NullEnrollmentPolicy{EnrollmentPolicy: db.EnrollmentPolicyPreCoded, Valid: true},
	}); err != nil {
		t.Fatalf("place: %v", err)
	}

	if err := setSwimPolicy(q, []string{"s1"}, db.EnrollmentPolicyAdminadded); err != nil {
		t.Fatalf("set_enrollment_policy: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM enrollments
		WHERE course_id = 'SWIM' AND student_id = 's1'
			AND policy = 'Admin added'`); n != 1 {
		t.Fatalf("policy not applied, matching rows = %d", n)
	}

	// Re-applying the same label is a no-op, not a P0002.
	if err := setSwimPolicy(q, []string{"s1"}, db.EnrollmentPolicyAdminadded); err != nil {
		t.Fatalf("idempotent set_enrollment_policy: %v", err)
	}

	// The seat was never released and stays droppable by the student.
	if err := selfDrop(q, "s1", "SWIM"); err != nil {
		t.Fatalf("student must still be able to drop after relabelling: %v", err)
	}
}

// The label and the lock move independently: whichever is left out
// stays as it was.
func TestSetEnrollmentPolicyKeepsWhatItIsNotGiven(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	ctx := context.Background()
	if err := q.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
		PCourseID:         "SWIM",
		PStudentIds:       []string{"s1"},
		PPolicy:           db.NullEnrollmentPolicy{EnrollmentPolicy: db.EnrollmentPolicyPreCoded, Valid: true},
		PStudentDroppable: pgtype.Bool{Bool: false, Valid: true},
	}); err != nil {
		t.Fatalf("place: %v", err)
	}

	if err := setSwimPolicy(q, []string{"s1"}, db.EnrollmentPolicyAdminadded); err != nil {
		t.Fatalf("relabel: %v", err)
	}

	expectState(t, selfDrop(q, "s1", "SWIM"), "YKG03")

	if err := q.SetEnrollmentPolicy(ctx, db.SetEnrollmentPolicyParams{
		PCourseID:         "SWIM",
		PStudentIds:       []string{"s1"},
		PStudentDroppable: pgtype.Bool{Bool: true, Valid: true},
	}); err != nil {
		t.Fatalf("unlock: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM enrollments
		WHERE student_id = 's1' AND policy = 'Admin added' AND student_droppable`); n != 1 {
		t.Fatalf("unlocking must keep the label, matching rows = %d", n)
	}
}

func TestSetEnrollmentPolicyRefusesMissingEnrollment(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	expectState(t, setSwimPolicy(q, []string{"s1"}, db.EnrollmentPolicyPreCoded), "P0002")

	// Partial presence is still P0002 and rolls back.
	if err := q.PlaceEnrollments(context.Background(), db.PlaceEnrollmentsParams{
		PCourseID:   "SWIM",
		PStudentIds: []string{"s1"},
		PPolicy:     db.NullEnrollmentPolicy{EnrollmentPolicy: db.EnrollmentPolicyPreCoded, Valid: true},
	}); err != nil {
		t.Fatalf("place: %v", err)
	}

	expectState(t, setSwimPolicy(q, []string{"s1", "s2"}, db.EnrollmentPolicyAdminadded), "P0002")

	if n := count(t, pool, `SELECT count(*) FROM enrollments
		WHERE course_id = 'SWIM' AND student_id = 's1' AND policy = 'Pre-coded'`); n != 1 {
		t.Fatalf("refused set_enrollment_policy must leave existing row unchanged")
	}
}
