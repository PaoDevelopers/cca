package db_test

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/PaoDevelopers/cca/internal/db"
)

// Staff course planning: Keep and the review status.
//
// Each is written only if the caller names it, because the two are
// separate controls on a row and a write naming both would carry back
// whatever the untouched one showed when the page loaded.

// onlyCourse reads the one course there is, as the admin list does.
func onlyCourse(t *testing.T, q *db.Queries) db.GetAdminCoursesRow {
	t.Helper()

	rows, err := q.GetAdminCourses(context.Background())
	if err != nil {
		t.Fatalf("admin courses: %v", err)
	}

	if len(rows) != 1 {
		t.Fatalf("admin list has %d courses, want 1", len(rows))
	}

	return rows[0]
}

func keep(v bool) pgtype.Bool {
	return pgtype.Bool{Bool: v, Valid: true}
}

func status(v db.ReviewStatus) db.NullReviewStatus {
	return db.NullReviewStatus{ReviewStatus: v, Valid: true}
}

// A new course starts unkept and unreviewed, and each write moves only
// the field it names.
func TestCoursePlanningWritesOnlyTheNamedField(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	if err := upsertCourses(q, []courseSpec{course("SWIM", nil)}); err != nil {
		t.Fatalf("import: %v", err)
	}

	got := onlyCourse(t, q)
	if got.KeepForNextBlock || got.ReviewStatus != db.ReviewStatusNotreviewed {
		t.Fatalf("new course: keep=%v status=%q, want false and Not reviewed",
			got.KeepForNextBlock, got.ReviewStatus)
	}

	ctx := context.Background()

	if _, err := q.UpdateCoursePlanning(ctx, db.UpdateCoursePlanningParams{
		ID: "SWIM", KeepForNextBlock: keep(true),
	}); err != nil {
		t.Fatalf("set keep: %v", err)
	}

	got = onlyCourse(t, q)
	if !got.KeepForNextBlock || got.ReviewStatus != db.ReviewStatusNotreviewed {
		t.Fatalf("after keep: keep=%v status=%q, want true and Not reviewed",
			got.KeepForNextBlock, got.ReviewStatus)
	}

	if _, err := q.UpdateCoursePlanning(ctx, db.UpdateCoursePlanningParams{
		ID: "SWIM", ReviewStatus: status(db.ReviewStatusApproved),
	}); err != nil {
		t.Fatalf("set status: %v", err)
	}

	got = onlyCourse(t, q)
	if !got.KeepForNextBlock || got.ReviewStatus != db.ReviewStatusApproved {
		t.Fatalf("after status: keep=%v status=%q, want true and Approved",
			got.KeepForNextBlock, got.ReviewStatus)
	}
}

// Zero rows is how the handler tells a missing course from a written
// one, so a write to no course must say so rather than succeed.
func TestCoursePlanningOnAnUnknownCourseWritesNothing(t *testing.T) {
	t.Parallel()
	_, q := fresh(t)

	rows, err := q.UpdateCoursePlanning(context.Background(), db.UpdateCoursePlanningParams{
		ID: "NOSUCH", KeepForNextBlock: keep(true),
	})
	if err != nil {
		t.Fatalf("planning: %v", err)
	}

	if rows != 0 {
		t.Errorf("wrote %d rows for a course that does not exist, want 0", rows)
	}
}

// The handler relies on this for its 400: a status outside the enum
// is invalid input, not a server fault.
func TestCoursePlanningRefusesAnUnknownStatus(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	if err := upsertCourses(q, []courseSpec{course("SWIM", nil)}); err != nil {
		t.Fatalf("import: %v", err)
	}

	_, err := q.UpdateCoursePlanning(context.Background(), db.UpdateCoursePlanningParams{
		ID: "SWIM", ReviewStatus: status("Maybe"),
	})
	expectState(t, err, "22P02")
}

// The course spreadsheet has no planning columns, so loading it again
// must not wipe what staff decided about the courses in it.
func TestCourseImportKeepsPlanning(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	if err := upsertCourses(q, []courseSpec{course("SWIM", nil)}); err != nil {
		t.Fatalf("import: %v", err)
	}

	if _, err := q.UpdateCoursePlanning(context.Background(), db.UpdateCoursePlanningParams{
		ID: "SWIM", KeepForNextBlock: keep(true), ReviewStatus: status(db.ReviewStatusDeclined),
	}); err != nil {
		t.Fatalf("planning: %v", err)
	}

	if err := upsertCourses(q, []courseSpec{
		course("SWIM", courseSpec{"name": "Swimming"}),
	}); err != nil {
		t.Fatalf("re-import: %v", err)
	}

	got := onlyCourse(t, q)
	if got.Name != "Swimming" {
		t.Fatalf("name = %q; the re-import did not land", got.Name)
	}

	if !got.KeepForNextBlock || got.ReviewStatus != db.ReviewStatusDeclined {
		t.Errorf("after re-import: keep=%v status=%q, want true and Declined",
			got.KeepForNextBlock, got.ReviewStatus)
	}
}
