package db_test

import (
	"context"
	"fmt"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/PaoDevelopers/cca/internal/db"
)

// The enrollment write functions: gates on the student path,
// the accept protocol on the admin path, swap atomicity,
// batch walk semantics.

// seedWrites: OPEN grade's window is open, SHUT grade's is closed.
// SWIM (2 seats) and ARTMON share MON1; ARTTUE is clash-free;
// CLUB is invite-only with no periods.
func seedWrites(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	exec(t, pool, `INSERT INTO categories (id, name) VALUES ('SPORT', 'Sports'), ('ART', 'Art');
		INSERT INTO grades (id, name, opens_at, closes_at, max_budgeted_periods, min_distinct_categories, sort_order) VALUES
			('OPEN', 'Open grade', now() - interval '1 hour', now() + interval '1 hour', 4, 0, 1),
			('SHUT', 'Shut grade', NULL, NULL, 4, 0, 2);
		INSERT INTO periods (id, name, sort_order) VALUES
			('MON1', 'Monday', 1), ('TUE1', 'Tuesday', 2), ('WED1', 'Wednesday', 3);
		INSERT INTO students (id, name, grade_id, legal_sex) VALUES
			('s1', 'Open One', 'OPEN', 'F'),
			('s2', 'Open Two', 'OPEN', 'M'),
			('s3', 'Shut One', 'SHUT', 'F');
		INSERT INTO courses (id, name, description, max_students, invite_only,
				teacher, teacher_email, location, term, cost, category_id) VALUES
			('SWIM', 'Swimming', '', 2, FALSE, '', '', '', 'Season', '', 'SPORT'),
			('CLUB', 'Invite club', '', 10, TRUE, '', '', '', 'Season', '', 'ART'),
			('ARTMON', 'Monday Art', '', 10, FALSE, '', '', '', 'Season', '', 'ART'),
			('ARTTUE', 'Tuesday Art', '', 10, FALSE, '', '', '', 'Season', '', 'ART');
		INSERT INTO course_periods (course_id, period_id) VALUES
			('SWIM', 'MON1'), ('ARTMON', 'MON1'), ('ARTTUE', 'TUE1')`)
}

func selfEnroll(q *db.Queries, student, course string) error {
	if err := q.SelfEnroll(context.Background(), db.SelfEnrollParams{
		PStudentID: student, PCourseID: course,
	}); err != nil {
		return fmt.Errorf("self_enroll: %w", err)
	}

	return nil
}

func selfDrop(q *db.Queries, student, course string) error {
	if err := q.SelfDrop(context.Background(), db.SelfDropParams{
		PStudentID: student, PCourseID: course,
	}); err != nil {
		return fmt.Errorf("self_drop: %w", err)
	}

	return nil
}

func enrolledCourses(t *testing.T, q *db.Queries, student string) []string {
	t.Helper()

	rows, err := q.GetEnrollmentsByStudent(context.Background(), student)
	if err != nil {
		t.Fatalf("GetEnrollmentsByStudent: %v", err)
	}

	ids := make([]string, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.CourseID)
	}

	return ids
}

func TestSelfEnrollAndDrop(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	// Happy path creates an Own pick row.
	if err := selfEnroll(q, "s1", "SWIM"); err != nil {
		t.Fatalf("self_enroll: %v", err)
	}

	rows, err := q.GetEnrollments(context.Background())
	if err != nil || len(rows) != 1 {
		t.Fatalf("rows %v, err %v", rows, err)
	}

	if rows[0].Policy != db.EnrollmentPolicyOwnpick {
		t.Fatalf("self-enrollment policy = %q, want Own pick", rows[0].Policy)
	}

	// Gates, each with its own state.
	expectState(t, selfEnroll(q, "s3", "SWIM"), "YKG01")    // window shut
	expectState(t, selfEnroll(q, "s2", "CLUB"), "YKG02")    // invite-only
	expectState(t, selfEnroll(q, "s2", "NOPE"), "P0002")    // no such course
	expectState(t, selfEnroll(q, "ghost", "SWIM"), "P0002") // no such student
	expectState(t, selfEnroll(q, "s1", "SWIM"), "23505")    // already enrolled

	// Students accept nothing: a clash refuses as YKV01,
	// leaving no row.
	expectCodes(t, selfEnroll(q, "s1", "ARTMON"), "clash:s1:ARTMON:SWIM:MON1")

	if got := enrolledCourses(t, q, "s1"); !slices.Equal(got, []string{"SWIM"}) {
		t.Fatalf("a refused self-enrollment must leave no row: %v", got)
	}

	// self_drop: gates and outcomes.
	expectState(t, selfDrop(q, "s1", "ARTMON"), "P0002") // not enrolled

	if err := selfDrop(q, "s1", "SWIM"); err != nil {
		t.Fatalf("self_drop: %v", err)
	}

	if got := enrolledCourses(t, q, "s1"); len(got) != 0 {
		t.Fatalf("self_drop must delete the row: %v", got)
	}

	// The label does not decide who may drop: Pre-coded and Admin added
	// go like any other unless locked. The window gate still binds.
	exec(t, pool, `INSERT INTO enrollments (student_id, course_id, policy)
		VALUES ('s1', 'SWIM', 'Pre-coded'), ('s1', 'ARTTUE', 'Admin added'),
			('s3', 'ARTMON', 'Own pick')`)

	if err := selfDrop(q, "s1", "SWIM"); err != nil {
		t.Fatalf("student must be able to drop Pre-coded: %v", err)
	}

	if err := selfDrop(q, "s1", "ARTTUE"); err != nil {
		t.Fatalf("student must be able to drop Admin added: %v", err)
	}

	expectState(t, selfDrop(q, "s3", "ARTMON"), "YKG01")

	// A locked row refuses whatever its label, and stays.
	exec(t, pool, `INSERT INTO enrollments (student_id, course_id, student_droppable, policy)
		VALUES ('s1', 'SWIM', FALSE, 'Pre-coded'), ('s1', 'ARTTUE', FALSE, 'Admin added')`)
	expectState(t, selfDrop(q, "s1", "SWIM"), "YKG03")
	expectState(t, selfDrop(q, "s1", "ARTTUE"), "YKG03")

	if got := enrolledCourses(t, q, "s1"); len(got) != 2 {
		t.Fatalf("a refused drop must keep the row: %v", got)
	}
}

func TestSelfSwap(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	ctx := context.Background()
	swap := func(student string, old []string, course string) error {
		return q.SelfSwap(ctx, db.SelfSwapParams{
			PStudentID: student, POldCourseIds: old, PCourseID: course,
		})
	}

	if err := selfEnroll(q, "s1", "SWIM"); err != nil {
		t.Fatalf("self_enroll: %v", err)
	}

	// Swapping SWIM for ARTMON succeeds only because SWIM is
	// disregarded: they share MON1.
	if err := swap("s1", []string{"SWIM"}, "ARTMON"); err != nil {
		t.Fatalf("swap: %v", err)
	}

	if got := enrolledCourses(t, q, "s1"); !slices.Equal(got, []string{"ARTMON"}) {
		t.Fatalf("the swap must drop the old row and add the new: %v", got)
	}

	// A refused swap changes nothing: swap back but against an
	// invite-only target.
	expectState(t, swap("s1", []string{"ARTMON"}, "CLUB"), "YKG02")

	if got := enrolledCourses(t, q, "s1"); !slices.Equal(got, []string{"ARTMON"}) {
		t.Fatalf("a refused swap must leave enrollments untouched: %v", got)
	}

	// Old rows must exist; swapping out Pre-coded or Admin added is allowed.
	expectState(t, swap("s1", []string{"SWIM"}, "ARTTUE"), "P0002")
	exec(t, pool, `UPDATE enrollments SET policy = 'Pre-coded'
		WHERE student_id = 's1' AND course_id = 'ARTMON'`)

	if err := swap("s1", []string{"ARTMON"}, "SWIM"); err != nil {
		t.Fatalf("swapping out a Pre-coded enrollment must succeed: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM enrollments
		WHERE student_id = 's1' AND course_id = 'SWIM' AND policy = 'Own pick'`); n != 1 {
		t.Fatalf("swap must write the new enrollment as Own pick")
	}

	exec(t, pool, `UPDATE enrollments SET student_droppable = FALSE
		WHERE student_id = 's1' AND course_id = 'SWIM'`)
	expectState(t, swap("s1", []string{"SWIM"}, "ARTMON"), "YKG03")
}

func TestPlaceAndRemoveEnrollments(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	ctx := context.Background()
	place := func(course string, students []string, policy db.EnrollmentPolicy, accept ...string) error {
		return q.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
			PCourseID: course, PStudentIds: students,
			PPolicy: db.NullEnrollmentPolicy{EnrollmentPolicy: policy, Valid: policy != ""},
			PAccept: accept,
		})
	}

	// The batch is atomic: SWIM holds 2, so the third element
	// violates capacity (earlier elements win the seats,
	// the code names the loser) and everything rolls back.
	expectCodes(t, place("SWIM", []string{"s1", "s2", "s3"}, db.EnrollmentPolicyPreCoded),
		"capacity:s3:SWIM")

	if n := count(t, pool, `SELECT count(*) FROM enrollments`); n != 0 {
		t.Fatalf("a refused batch must leave no rows; left %d", n)
	}

	// With the violation accepted, the whole batch lands,
	// including the over-capacity row, with the policy as given.
	if err := place("SWIM", []string{"s1", "s2", "s3"}, db.EnrollmentPolicyPreCoded,
		"capacity:s3:SWIM"); err != nil {
		t.Fatalf("accepted batch: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM enrollments
		WHERE course_id = 'SWIM' AND policy = 'Pre-coded'`); n != 3 {
		t.Fatalf("landed rows with Pre-coded = %d, want 3", n)
	}

	// Omitted policy defaults to Admin added in SQL; a stale accept is ignored.
	if err := place("ARTTUE", []string{"s3"}, "", "capacity:s3:SWIM"); err != nil {
		t.Fatalf("a stale accept must not block a clean placement: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM enrollments
		WHERE course_id = 'ARTTUE' AND student_id = 's3' AND policy = 'Admin added'`); n != 1 {
		t.Fatalf("omitted policy must default to Admin added")
	}

	// Novel violations block a resubmission naming another.
	expectCodes(t, place("ARTMON", []string{"s1"}, db.EnrollmentPolicyAdminadded, "capacity:s1:ARTMON"),
		"clash:s1:ARTMON:SWIM:MON1")

	// No gates on the admin path: s3's window is shut and CLUB is
	// invite-only, yet placement proceeds.
	if err := place("CLUB", []string{"s3"}, db.EnrollmentPolicyAdminadded); err != nil {
		t.Fatalf("admin placement must ignore window and membership gates: %v", err)
	}

	if got := enrolledCourses(t, q, "s3"); !slices.Equal(got, []string{"ARTTUE", "CLUB", "SWIM"}) {
		t.Fatalf("s3's enrollments: %v", got)
	}

	// remove_enrollments removes anything; missing rows are P0002.
	if err := q.RemoveEnrollments(ctx, db.RemoveEnrollmentsParams{
		PCourseID: "SWIM", PStudentIds: []string{"s1", "s2"},
	}); err != nil {
		t.Fatalf("remove: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM enrollments WHERE course_id = 'SWIM'`); n != 1 {
		t.Fatalf("removal must delete exactly the named enrollments; %d left", n)
	}

	expectState(t, q.RemoveEnrollments(ctx, db.RemoveEnrollmentsParams{
		PCourseID: "SWIM", PStudentIds: []string{"s1"},
	}), "P0002")
}

// Raising capacity when placing into a full course happens inside the
// same course lock and transaction, so it fits exactly the kept
// students and rolls back if another rule refuses the batch.
func TestPlaceEnrollmentsRaiseCapacity(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	ctx := context.Background()

	// SWIM has capacity 2. Place s1, s2, s3 with raise requested for all three:
	// s1 and s2 take the 2 existing seats, s3 bumps capacity from 2 to 3.
	if err := q.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
		PCourseID:              "SWIM",
		PStudentIds:            []string{"s1", "s2", "s3"},
		PPolicy:                db.NullEnrollmentPolicy{EnrollmentPolicy: db.EnrollmentPolicyPreCoded, Valid: true},
		PRaiseCapacityStudents: []string{"s1", "s2", "s3"},
	}); err != nil {
		t.Fatalf("place with raise capacity: %v", err)
	}

	if maxCap := count(t, pool, `SELECT max_students FROM courses WHERE id = 'SWIM'`); maxCap != 3 {
		t.Fatalf("SWIM max_students = %d, want 3", maxCap)
	}

	// If another rule (clash) refuses the batch, the capacity raise rolls back too.
	exec(t, pool, `UPDATE courses SET max_students = 0 WHERE id = 'ARTMON'`)
	expectCodes(t, q.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
		PCourseID:              "ARTMON",
		PStudentIds:            []string{"s1"},
		PPolicy:                db.NullEnrollmentPolicy{EnrollmentPolicy: db.EnrollmentPolicyAdminadded, Valid: true},
		PRaiseCapacityStudents: []string{"s1"},
	}), "clash:s1:ARTMON:SWIM:MON1")

	if maxCap := count(t, pool, `SELECT max_students FROM courses WHERE id = 'ARTMON'`); maxCap != 0 {
		t.Fatalf("refused batch must roll back capacity raise; got %d, want 0", maxCap)
	}

	// Accepting the clash while raising capacity lets s1 in and sets capacity to 1.
	if err := q.PlaceEnrollments(ctx, db.PlaceEnrollmentsParams{
		PCourseID:              "ARTMON",
		PStudentIds:            []string{"s1"},
		PPolicy:                db.NullEnrollmentPolicy{EnrollmentPolicy: db.EnrollmentPolicyAdminadded, Valid: true},
		PAccept:                []string{"clash:s1:ARTMON:SWIM:MON1"},
		PRaiseCapacityStudents: []string{"s1"},
	}); err != nil {
		t.Fatalf("place accepting clash and raising capacity: %v", err)
	}

	if maxCap := count(t, pool, `SELECT max_students FROM courses WHERE id = 'ARTMON'`); maxCap != 1 {
		t.Fatalf("ARTMON max_students = %d, want 1", maxCap)
	}
}

// Accepting is per violation, not "override everything": a partial
// confirmation refuses exactly the remainder, so a violation that
// appeared after the dialog was shown still stops the write.
func TestAcceptingSomeViolationsRefusesTheRest(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedWrites(t, pool)

	// Taking SWIM breaks two rules at once: it clashes with ARTMON and
	// goes over the cap.
	exec(t, pool, `UPDATE grades SET max_budgeted_periods = 1 WHERE id = 'OPEN'`)

	place := func(course string, accept ...string) error {
		return q.PlaceEnrollments(context.Background(), db.PlaceEnrollmentsParams{
			PCourseID: course, PStudentIds: []string{"s1"}, PAccept: accept,
		})
	}

	const clash, budget = "clash:s1:ARTMON:SWIM:MON1", "budget:s1"

	if err := place("ARTMON"); err != nil {
		t.Fatalf("place ARTMON: %v", err)
	}

	expectCodes(t, place("SWIM"), clash, budget)
	expectCodes(t, place("SWIM", clash), budget)
	expectCodes(t, place("SWIM", budget), clash)

	if got := enrolledCourses(t, q, "s1"); !slices.Equal(got, []string{"ARTMON"}) {
		t.Fatalf("a partly-accepted write must place nothing: %v", got)
	}

	if err := place("SWIM", clash, budget); err != nil {
		t.Fatalf("accepting every code was still refused: %v", err)
	}
}

func TestParseEnrollmentPolicies(t *testing.T) {
	t.Parallel()
	_, q := fresh(t)

	got, err := q.ParseEnrollmentPolicies(context.Background(), []string{
		"", "   ", "Pre-coded", "pre-coded", "Own pick", "OWN PICK",
		"Admin added", "Admin Added", "Force",
	})
	if err != nil {
		t.Fatalf("ParseEnrollmentPolicies: %v", err)
	}

	want := []string{
		"Pre-coded", "Pre-coded", "Pre-coded", "Pre-coded",
		"Own pick", "Own pick", "Admin added", "Admin added", "",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %q, want %q", got, want)
	}
}
