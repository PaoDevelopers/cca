package web //nolint:testpackage

import (
	"bytes"
	"errors"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"

	"github.com/PaoDevelopers/cca/internal/db"
)

func enrolled(studentID, courseID string) db.VEnrollment {
	//exhaustruct:ignore
	return db.VEnrollment{StudentID: studentID, CourseID: courseID}
}

func TestThePowerSchoolWorkbookRoundTrips(t *testing.T) {
	t.Parallel()

	// s14003 sorts before s2001 as text and after it as a number.
	// test.teacher has no number and is left out.
	rows := powerSchoolRows([]db.VEnrollment{
		enrolled("s14003", "2VSWIMMING"),
		enrolled("test.teacher", "CH"),
		enrolled("s2001", "CH"),
		enrolled("s2001", "210DAYTTA"),
	})

	buf, err := powerSchoolWorkbook(rows, "SJCCA")
	if err != nil {
		t.Fatalf("build the workbook: %v", err)
	}

	book, err := excelize.OpenReader(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatalf("reopen the workbook: %v", err)
	}
	defer func() {
		_ = book.Close()
	}()

	if sheets := book.GetSheetList(); !slices.Equal(sheets, []string{"Sheet1"}) {
		t.Fatalf("sheets = %v, want only Sheet1", sheets)
	}

	if dimension, err := book.GetSheetDimension("Sheet1"); err != nil || dimension != "A1:C4" {
		t.Errorf("dimension = %q (%v), want A1:C4", dimension, err)
	}

	got, err := book.GetRows("Sheet1")
	if err != nil {
		t.Fatalf("read Sheet1: %v", err)
	}

	want := [][]string{
		{"Student Number", "Section Number", "Course ID"},
		{"2001", "210DAYTTA", "SJCCA"},
		{"2001", "CH", "SJCCA"},
		{"14003", "2VSWIMMING", "SJCCA"},
	}
	if !slices.EqualFunc(got, want, slices.Equal) {
		t.Errorf("rows = %v, want %v", got, want)
	}

	// Excel omits the type of a numeric cell, which excelize reports as
	// unset.
	for cell, wantType := range map[string]excelize.CellType{
		"A1": excelize.CellTypeSharedString,
		"A2": excelize.CellTypeUnset,
		"B2": excelize.CellTypeSharedString,
		"C2": excelize.CellTypeSharedString,
	} {
		if gotType, err := book.GetCellType("Sheet1", cell); err != nil || gotType != wantType {
			t.Errorf("%s has type %v (%v), want %v", cell, gotType, err, wantType)
		}
	}

	read, shape, err := readSpreadsheetUploadAny(httptest.NewRecorder(),
		uploadFile(t, "powerschool_enrollments.xlsx", buf.Bytes()),
		enrollmentImportColumns, enrollmentExportColumns, powerSchoolColumns)
	if err != nil {
		t.Fatalf("the file the export produced was refused: %v", err)
	}

	if shape != 2 {
		t.Fatalf("shape = %d, want PowerSchool's", shape)
	}

	imported, err := powerSchoolImportRows(read, "SJCCA")
	if err != nil {
		t.Fatalf("convert: %v", err)
	}

	wantImported := [][]string{
		{"210DAYTTA", "s2001", "true", "false"},
		{"CH", "s2001", "true", "false"},
		{"2VSWIMMING", "s14003", "true", "false"},
	}
	if !slices.EqualFunc(imported, wantImported, slices.Equal) {
		t.Errorf("imported = %v, want %v", imported, wantImported)
	}
}

func TestPowerSchoolImportRefusesBadCells(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name   string
		row    []string
		column string
	}{
		{"another course", []string{"1002", "CH", "MATH"}, "Course ID"},
		{"no course", []string{"1002", "CH", ""}, "Course ID"},
		{"prefixed student", []string{"s1002", "CH", "SJCCA"}, "Student Number"},
		{"fraction", []string{"1002.5", "CH", "SJCCA"}, "Student Number"},
		{"no student", []string{"", "CH", "SJCCA"}, "Student Number"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			_, err := powerSchoolImportRows([][]string{{"1001", "CH", "SJCCA"}, tt.row}, "SJCCA")
			if !errors.Is(err, errBadCell) {
				t.Fatalf("error = %v, want a bad cell", err)
			}

			for _, want := range []string{"row 3", tt.column} {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("message does not mention %q: %v", want, err)
				}
			}
		})
	}
}
