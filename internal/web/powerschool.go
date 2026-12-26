package web

import (
	"bytes"
	"cmp"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/xuri/excelize/v2"

	"github.com/PaoDevelopers/cca/internal/db"
)

// PowerSchool's own enrollment layout. Section Number is the CCA
// course id; Course ID is one constant for the school, from config.
//
//nolint:gochecknoglobals
var powerSchoolColumns = []string{"Student Number", "Section Number", "Course ID"}

type powerSchoolRow struct {
	studentNumber uint64
	sectionNumber string
}

// powerSchoolRows leaves out an id with no number in it: a staff test
// account, which PowerSchool has no student for.
func powerSchoolRows(enrollments []db.VEnrollment) []powerSchoolRow {
	rows := make([]powerSchoolRow, 0, len(enrollments))

	for _, e := range enrollments {
		number, err := strconv.ParseUint(strings.TrimPrefix(e.StudentID, "s"), 10, 64)
		if err != nil {
			continue
		}

		rows = append(rows, powerSchoolRow{studentNumber: number, sectionNumber: e.CourseID})
	}

	slices.SortFunc(rows, func(a, b powerSchoolRow) int {
		return cmp.Or(
			cmp.Compare(a.studentNumber, b.studentNumber),
			strings.Compare(a.sectionNumber, b.sectionNumber))
	})

	return rows
}

func powerSchoolWorkbook(rows []powerSchoolRow, courseID string) (*bytes.Buffer, error) {
	book := excelize.NewFile()
	defer func() {
		_ = book.Close()
	}()

	if err := book.SetSheetRow("Sheet1", "A1", &powerSchoolColumns); err != nil {
		return nil, fmt.Errorf("write PowerSchool header: %w", err)
	}

	for i, row := range rows {
		cells := []any{row.studentNumber, row.sectionNumber, courseID}
		if err := book.SetSheetRow("Sheet1", "A"+strconv.Itoa(i+2), &cells); err != nil {
			return nil, fmt.Errorf("write PowerSchool row: %w", err)
		}
	}

	// excelize leaves this at A1, and some readers stop where it says.
	if err := book.SetSheetDimension("Sheet1", "A1:C"+strconv.Itoa(len(rows)+1)); err != nil {
		return nil, fmt.Errorf("set PowerSchool sheet dimension: %w", err)
	}

	buf, err := book.WriteToBuffer()
	if err != nil {
		return nil, fmt.Errorf("encode PowerSchool workbook: %w", err)
	}

	return buf, nil
}

// powerSchoolImportRows turns PowerSchool's three columns into the
// import's four. The file states neither policy nor lock; new rows are
// Pre-coded and droppable, while existing enrollments keep theirs.
func powerSchoolImportRows(rows [][]string, courseID string) ([][]string, error) {
	out := make([][]string, 0, len(rows))

	for i, row := range rows {
		if _, err := strconv.ParseUint(row[0], 10, 64); err != nil {
			return nil, rowError(i, fmt.Sprintf("Student Number: %q is not a number", row[0]))
		}

		if row[2] != courseID {
			return nil, rowError(i, fmt.Sprintf("Course ID: expected %q, got %q", courseID, row[2]))
		}

		out = append(out, []string{row[1], "s" + row[0], "true", ""})
	}

	return out, nil
}

func (app *Server) handleAdmEnrollmentsExportPowerSchool(w http.ResponseWriter, r *http.Request, aui *UserInfoAdmin) {
	app.logRequestStart(r, "handleAdmEnrollmentsExportPowerSchool", slog.String("admin_username", aui.Username))

	ctx, cancel := readCtx(r.Context())
	defer cancel()

	enrollments, err := app.queries.GetEnrollments(ctx)
	if err != nil {
		app.apiDBError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	rows := powerSchoolRows(enrollments)

	buf, err := powerSchoolWorkbook(rows, app.config.PowerSchool.CourseID)
	if err != nil {
		app.apiInternalError(r, w, err, slog.String("admin_username", aui.Username))

		return
	}

	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="powerschool_enrollments.xlsx"`)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	if _, err := w.Write(buf.Bytes()); err != nil {
		app.logWarn(r, logMsgHTTPResponseError, slog.Any("error", err))

		return
	}

	app.logInfo(r, logMsgAdminEnrollmentsPowerSchool,
		slog.String("admin_username", aui.Username), slog.Int("row_count", len(rows)))
}
