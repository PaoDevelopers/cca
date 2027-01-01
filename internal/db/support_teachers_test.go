package db_test

import (
	"context"
	"encoding/json/v2"
	"slices"
	"testing"

	"github.com/PaoDevelopers/cca/internal/db"
)

// Support teachers: any number on a course beside its one lead, each
// with an address, written through the form or as one spreadsheet cell.

func supportJSON(t *testing.T, teachers ...db.SupportTeacher) []byte {
	t.Helper()

	payload, err := json.Marshal(db.SupportTeachers(teachers))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}

	return payload
}

func wantSupport(t *testing.T, q *db.Queries, course string, want ...db.SupportTeacher) {
	t.Helper()

	got := courseByID(t, q, course).SupportTeachers
	if got == nil {
		t.Fatalf("%s: support teachers are nil; the browser would read null", course)
	}

	if !slices.Equal(got, want) {
		t.Fatalf("%s: support teachers = %+v, want %+v", course, got, want)
	}
}

func TestTheCourseFormStoresSupportTeachers(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourses(t, pool)

	ctx := context.Background()
	zoe := db.SupportTeacher{Name: "Zoe Zhang", Email: "zoe@example.org"}
	amy := db.SupportTeacher{Name: "Chan, Amy", Email: "amy@example.org"}
	bare := db.SupportTeacher{Name: "", Email: "office@example.org"}

	wantSupport(t, q, "MAIN")

	// In the order given, not sorted: staff list them for a reason.
	if err := q.CreateCourse(ctx, db.CreateCourseParams{
		PCourseID: "NEW", PName: "New", PCategoryID: "ART",
		PSupportTeachers: supportJSON(t, zoe, amy, bare),
	}); err != nil {
		t.Fatalf("create: %v", err)
	}

	wantSupport(t, q, "NEW", zoe, amy, bare)

	// Editing replaces the list, and an address repeated in another
	// case is the same person.
	p := mainCourse()
	p.PSupportTeachers = supportJSON(t, amy, zoe,
		db.SupportTeacher{Name: "Amy again", Email: "AMY@example.org"})

	if err := q.UpdateCourse(ctx, p); err != nil {
		t.Fatalf("update: %v", err)
	}

	wantSupport(t, q, "MAIN", amy, zoe)

	p.PSupportTeachers = supportJSON(t, zoe)
	if err := q.UpdateCourse(ctx, p); err != nil {
		t.Fatalf("update: %v", err)
	}

	wantSupport(t, q, "MAIN", zoe)

	// NULL reads as empty, as the other lists do.
	p.PSupportTeachers = nil
	if err := q.UpdateCourse(ctx, p); err != nil {
		t.Fatalf("update: %v", err)
	}

	wantSupport(t, q, "MAIN")

	// They follow their course through a rename and out with it.
	if _, err := q.RenameCourseID(ctx, db.RenameCourseIDParams{ID: "NEW", ID_2: "NEWER"}); err != nil {
		t.Fatalf("rename: %v", err)
	}

	wantSupport(t, q, "NEWER", zoe, amy, bare)

	if err := q.DeleteCourse(ctx, "NEWER"); err != nil {
		t.Fatalf("delete: %v", err)
	}

	if n := count(t, pool, `SELECT count(*) FROM course_support_teachers`); n != 0 {
		t.Fatalf("%d support teachers outlived their course", n)
	}
}

func TestSupportTeachersAreRefusedWithoutAUsableAddress(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourses(t, pool)

	for _, bad := range []db.SupportTeacher{
		{Name: "No address", Email: ""},
		{Name: "Not one", Email: "amy"},
		{Name: "Two at once", Email: "amy@example.org;zoe@example.org"},
		{Name: "Spaced", Email: "amy @example.org"},
		// What would not survive being written as "Name <address>".
		{Name: "Amy <deputy>", Email: "amy@example.org"},
		{Name: "Amy; Zoe", Email: "amy@example.org"},
	} {
		p := mainCourse()
		p.PSupportTeachers = supportJSON(t, bad)
		expectState(t, q.UpdateCourse(context.Background(), p), "23514")
	}

	wantSupport(t, q, "MAIN")
}

func TestTheImportReadsSupportTeachersFromOneCell(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	amy := db.SupportTeacher{Name: "Chan, Amy", Email: "amy@example.org"}
	zoe := db.SupportTeacher{Name: "Zoe", Email: "zoe@example.org"}
	bare := db.SupportTeacher{Name: "", Email: "office@example.org"}

	for cell, want := range map[string][]db.SupportTeacher{
		"Chan, Amy <amy@example.org>; Zoe <zoe@example.org>":    {amy, zoe},
		"  Zoe<zoe@example.org> ;; office@example.org ; ":       {zoe, bare},
		"Zoe < zoe@example.org >\nChan, Amy <amy@example.org>":  {zoe, amy},
		"<office@example.org>":                                  {bare},
		"Zoe <zoe@example.org>; Zoe Zhang <ZOE@example.org>":    {zoe},
		"Zoe\u00a0<zoe@example.org>;\u3000<office@example.org>": {zoe, bare},
		"": nil,
	} {
		if err := upsertCourses(q, []courseSpec{
			course("SWIM", courseSpec{"support_teachers": cell}),
		}); err != nil {
			t.Fatalf("import %q: %v", cell, err)
		}

		wantSupport(t, q, "SWIM", want...)
	}
}

// A file exported before the column existed says nothing about support
// teachers, which is not the same as saying there are none.
func TestAnImportWithoutTheColumnLeavesSupportTeachersAlone(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	zoe := db.SupportTeacher{Name: "Zoe", Email: "zoe@example.org"}

	if err := upsertCourses(q, []courseSpec{
		course("SWIM", courseSpec{"support_teachers": "Zoe <zoe@example.org>"}),
	}); err != nil {
		t.Fatalf("import: %v", err)
	}

	if err := upsertCourses(q, []courseSpec{
		course("SWIM", courseSpec{"name": "Renamed"}),
	}); err != nil {
		t.Fatalf("import without the column: %v", err)
	}

	wantSupport(t, q, "SWIM", zoe)

	if name := courseByID(t, q, "SWIM").Name; name != "Renamed" {
		t.Fatalf("name = %q; the rest of the row must still apply", name)
	}
}

func TestTheImportNamesTheSupportTeachersColumn(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	pgErr := pgError(t, upsertCourses(q, []courseSpec{
		course("GOOD", courseSpec{"support_teachers": "zoe@example.org"}),
		course("BAD", courseSpec{"support_teachers": "zoe@example.org; Amy"}),
		course("WORSE", courseSpec{"support_teachers": "Amy <amy@example.org> Zoe"}),
	}), "YKD01")

	var bad []struct {
		ID         string `json:"id"`
		Field      string `json:"field"`
		Constraint string `json:"constraint"`
	}
	if err := json.Unmarshal([]byte(pgErr.Detail), &bad); err != nil {
		t.Fatalf("decode %q: %v", pgErr.Detail, err)
	}

	if len(bad) != 2 {
		t.Fatalf("malformed = %+v, want BAD and WORSE", bad)
	}

	for _, element := range bad {
		if element.Field != "support_teachers" || element.Constraint != "email_address_check" {
			t.Errorf("%s: field %q, constraint %q", element.ID, element.Field, element.Constraint)
		}
	}
}

// The export is the import's inverse, so a file can go out, be edited
// and come back.
func TestSupportTeachersSurviveTheSpreadsheetRoundTrip(t *testing.T) {
	t.Parallel()
	pool, q := fresh(t)
	seedCourseUpsert(t, pool)

	want := []db.SupportTeacher{
		{Name: "Chan, Amy", Email: "amy@example.org"},
		{Name: "", Email: "office@example.org"},
	}

	if err := q.CreateCourse(context.Background(), db.CreateCourseParams{
		PCourseID: "SWIM", PName: "Swimming", PCategoryID: "SPORT",
		PSupportTeachers: supportJSON(t, want...),
	}); err != nil {
		t.Fatalf("create: %v", err)
	}

	rows, err := q.GetCoursesForExport(context.Background())
	if err != nil || len(rows) != 1 {
		t.Fatalf("GetCoursesForExport: %v (%d)", err, len(rows))
	}

	cell := rows[0].SupportTeachersCell
	if cell != "Chan, Amy <amy@example.org>; office@example.org" {
		t.Fatalf("cell = %q", cell)
	}

	if err := upsertCourses(q, []courseSpec{
		course("SWIM", courseSpec{"support_teachers": cell}),
	}); err != nil {
		t.Fatalf("re-import: %v", err)
	}

	wantSupport(t, q, "SWIM", want...)
}
