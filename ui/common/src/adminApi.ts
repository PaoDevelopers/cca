import { asArray, getJSON, sendForm, sendJSON } from "./http"
import type {
	AdminEnrollment,
	Category,
	Course,
	EntityID,
	EnrollmentPolicy,
	Grade,
	LegalSex,
	Period,
	PeriodID,
	RequirementStatus,
	StudentID,
	SupportTeacher,
	Violation,
} from "./types"

// Writes that can surface negotiable violations take an `accept` list:
// the codes from a previous attempt's 409 that the administrator has
// confirmed. Everything else has no such parameter, because nothing
// else can break a rule — that is the test working, and it is why the
// override checkbox is gone.

// Categories.

export async function fetchCategories(): Promise<Category[]> {
	return asArray(await getJSON<Category[] | null>("/admin/api/categories"))
}

export function createCategory(id: EntityID, name: string): Promise<void> {
	return sendJSON("/admin/api/categories", "POST", { id, name })
}

export function renameCategory(id: EntityID, name: string): Promise<void> {
	return sendJSON(`/admin/api/categories/${encodeURIComponent(id)}`, "PUT", {
		name,
	})
}

export function deleteCategory(id: EntityID): Promise<void> {
	return sendJSON(`/admin/api/categories/${encodeURIComponent(id)}`, "DELETE")
}

// Periods.

export async function fetchPeriods(): Promise<Period[]> {
	return asArray(await getJSON<Period[] | null>("/admin/api/periods"))
}

export function createPeriod(id: PeriodID, name: string): Promise<void> {
	return sendJSON("/admin/api/periods", "POST", { id, name })
}

export function renamePeriod(id: PeriodID, name: string): Promise<void> {
	return sendJSON(`/admin/api/periods/${encodeURIComponent(id)}`, "PUT", {
		name,
	})
}

// Declarative: the request names the whole order, which is what the
// administrator is looking at. Idempotent, so a double-click is
// harmless, and there is no relative "move up" that reorders twice.
export function setPeriodOrder(ids: PeriodID[]): Promise<void> {
	return sendJSON("/admin/api/periods/order", "POST", { ids })
}

export function deletePeriod(id: PeriodID): Promise<void> {
	return sendJSON(`/admin/api/periods/${encodeURIComponent(id)}`, "DELETE")
}

// Grades.

export async function fetchGrades(): Promise<Grade[]> {
	return asArray(await getJSON<Grade[] | null>("/admin/api/grades"))
}

export function createGrade(
	id: EntityID,
	name: string,
	maxBudgetedPeriods: number | null,
	minDistinctCategories: number,
): Promise<void> {
	return sendJSON("/admin/api/grades", "POST", {
		id,
		name,
		max_budgeted_periods: maxBudgetedPeriods,
		min_distinct_categories: minDistinctCategories,
	})
}

export function updateGrade(
	id: EntityID,
	name: string,
	minDistinctCategories: number,
): Promise<void> {
	return sendJSON(`/admin/api/grades/${encodeURIComponent(id)}`, "PUT", {
		name,
		min_distinct_categories: minDistinctCategories,
	})
}

// Null bounds mean what their absence says: no opens_at is a closed
// window, no closes_at is one that stays open until someone closes it.
// Nothing fires at either bound; openness is derived wherever it is
// read.
// Sets one or both bounds of a grade's enrollment window.
//
// A bound that is left out is left alone, and null clears it — three
// states, not two, because "no such bound" is itself a value. Only the
// boxes the administrator actually edited are sent, so a card built
// before somebody else moved the other bound cannot carry the stale
// value it was built with back into the database.
export function setGradeWindow(
	id: EntityID,
	bounds: { opens_at?: string | null; closes_at?: string | null },
): Promise<void> {
	return sendJSON(
		`/admin/api/grades/${encodeURIComponent(id)}/window`,
		"PUT",
		bounds,
	)
}

// The two manual levers. Neither takes an instant, deliberately: the
// only clock that decides whether a window is open is the database's,
// and every reading taken here was a different clock's, rounded to the
// minute by the box it came out of. They send nothing and let the
// statement that writes the bound read the time.
//
// Opening leaves a scheduled closing time alone — starting early says
// nothing about when to stop — and is refused (409) if that closing
// time has already passed, since the row would then say the window
// shuts before it starts.
export function openWindowNow(id: EntityID): Promise<void> {
	return sendJSON(
		`/admin/api/grades/${encodeURIComponent(id)}/window/open`,
		"POST",
		{},
	)
}

// Leaves opens_at alone, so the card can still say when the window
// ran. A window that was not running is not an error to close.
export function closeWindowNow(id: EntityID): Promise<void> {
	return sendJSON(
		`/admin/api/grades/${encodeURIComponent(id)}/window/close`,
		"POST",
		{},
	)
}

// Shuts every window that is open right now, leaving the schedules
// alone: a grade that has not opened yet keeps its future opens_at.
//
// One call rather than a walk over the cards, because the walk is
// slowest exactly when it matters — the end of a season, with students
// still acting in the grades not yet reached.
export function closeAllWindows(): Promise<void> {
	return sendJSON("/admin/api/grades/close", "POST", {})
}

// The one grade field that is an input to a negotiable rule: lowering
// the cap can put students already enrolled over it.
export function setGradeBudget(
	id: EntityID,
	maxBudgetedPeriods: number | null,
	accept: string[] = [],
): Promise<void> {
	return sendJSON(
		`/admin/api/grades/${encodeURIComponent(id)}/budget`,
		"PUT",
		{ max_budgeted_periods: maxBudgetedPeriods, accept },
	)
}

export function setGradeOrder(ids: EntityID[]): Promise<void> {
	return sendJSON("/admin/api/grades/order", "POST", { ids })
}

// One form, one save: the whole requirement set is replaced, so the
// operation is idempotent and there is no create-then-delete dance.
export function setGradeRequirements(
	id: EntityID,
	requirements: Array<{ min_period_count: number; category_ids: EntityID[] }>,
): Promise<void> {
	return sendJSON(
		`/admin/api/grades/${encodeURIComponent(id)}/requirements`,
		"PUT",
		{ requirements },
	)
}

export function deleteGrade(id: EntityID): Promise<void> {
	return sendJSON(`/admin/api/grades/${encodeURIComponent(id)}`, "DELETE")
}

// Courses.

// A course is one form and one save button, so its attributes, its
// periods, its two restriction lists and its capacity all travel
// together and are judged together.
export interface CourseInput {
	id: EntityID
	name: string
	description: string
	category_id: EntityID
	teacher: string
	teacher_email: string
	support_teachers: SupportTeacher[]
	location: string
	term: string
	cost: string
	// null asks for a course with no cap; see @common/capacity.
	max_students: number | null
	invite_only: boolean
	period_ids: PeriodID[]
	allowed_legal_sexes: LegalSex[]
	allowed_grade_ids: EntityID[]
	accept: string[]
}

export const reviewStatuses = [
	"Not reviewed",
	"Pending",
	"Approved",
	"Declined",
] as const
export type ReviewStatus = (typeof reviewStatuses)[number]
export interface AdminCourse extends Course {
	keep_for_next_block: boolean
	review_status: ReviewStatus
}
export function updateCoursePlanning(
	id: EntityID,
	change: { keep_for_next_block?: boolean; review_status?: ReviewStatus },
): Promise<void> {
	return sendJSON(
		`/admin/api/courses/${encodeURIComponent(id)}/planning`,
		"PUT",
		change,
	)
}

export async function fetchAdminCourses(): Promise<AdminCourse[]> {
	return asArray(await getJSON<AdminCourse[] | null>("/admin/api/courses"))
}

// Creating cannot violate anything: a new course has no enrollees to
// re-judge.
export function createCourse(input: CourseInput): Promise<void> {
	return sendJSON("/admin/api/courses", "POST", input)
}

export function updateCourse(id: EntityID, input: CourseInput): Promise<void> {
	return sendJSON(
		`/admin/api/courses/${encodeURIComponent(id)}`,
		"PUT",
		input,
	)
}

// Its own operation, not an attribute edit: it cascades through
// enrollments and invalidates any outstanding accept code naming the
// course.
export function renameCourseID(id: EntityID, newID: EntityID): Promise<void> {
	return sendJSON(`/admin/api/courses/${encodeURIComponent(id)}/id`, "PUT", {
		id: newID,
	})
}

export function deleteCourse(id: EntityID): Promise<void> {
	return sendJSON(`/admin/api/courses/${encodeURIComponent(id)}`, "DELETE")
}

// Students.

export interface StudentInput {
	id: StudentID
	name: string
	grade_id: EntityID
	legal_sex: LegalSex
}

export interface AdminStudent extends StudentInput {
	requirements_adjusted: boolean
	// Staff only; "" when there are none or no adjustment.
	requirement_notes: string
}

export async function fetchStudents(): Promise<AdminStudent[]> {
	return asArray(await getJSON<AdminStudent[] | null>("/admin/api/students"))
}

// One call for the roster import and the single-student edit alike:
// both mean "make these students be so". Idempotent, so re-sending
// either changes nothing, and every malformed element comes back at
// once rather than one per attempt.
export function upsertStudents(
	students: StudentInput[],
	accept: string[] = [],
): Promise<void> {
	return sendJSON("/admin/api/students", "PUT", { students, accept })
}

export function deleteStudent(id: StudentID): Promise<void> {
	return sendJSON(`/admin/api/students/${encodeURIComponent(id)}`, "DELETE")
}

// Ticks or clears a student's requirements adjustment. Clearing deletes
// the notes and the manual OK; ticking leaves a manual OK as it was.
export function setRequirementAdjustment(
	id: StudentID,
	adjusted: boolean,
	notes: string,
): Promise<void> {
	return sendJSON(
		`/admin/api/students/${encodeURIComponent(id)}/adjustment`,
		"PUT",
		{ adjusted, notes },
	)
}

// Agrees to the student's activities as they stand, with these notes.
export function approveRequirementAdjustment(
	id: StudentID,
	notes: string,
): Promise<void> {
	return sendJSON(
		`/admin/api/students/${encodeURIComponent(id)}/adjustment/ok`,
		"POST",
		{ notes },
	)
}

// Signs this browser in as a student, for looking at what they are
// being shown. It writes the student cookie only, so the admin session
// in the tab that asked for it survives; the student area then opens
// in a tab of its own.
export function startStudentSession(id: StudentID): Promise<void> {
	return sendJSON(
		`/admin/api/students/${encodeURIComponent(id)}/session`,
		"POST",
	)
}

// Enrollments.

export async function fetchEnrollments(): Promise<AdminEnrollment[]> {
	return asArray(
		await getJSON<AdminEnrollment[] | null>("/admin/api/enrollments"),
	)
}

// An import row set aside to decide later. Not an enrollment: the
// student holds no seat until it is resumed and kept.
export interface PendingEnrollment {
	student_id: StudentID
	course_id: EntityID
	student_droppable: boolean
	policy: EnrollmentPolicy
	// The uploaded file it came from; each file is its own draft.
	source: string
}

export async function fetchPendingEnrollments(): Promise<PendingEnrollment[]> {
	return asArray(
		await getJSON<PendingEnrollment[] | null>(
			"/admin/api/enrollments/pending",
		),
	)
}

// One course, many students: that is the unit the database locks and
// judges as a whole. The student order matters — they compete for the
// same seats, and earlier entries win when a course fills mid-batch —
// so it is never sorted or deduplicated on the way.
export function placeEnrollments(
	courseID: EntityID,
	studentIDs: StudentID[],
	policy: EnrollmentPolicy,
	studentDroppable: boolean,
	accept: string[] = [],
	raiseCapacity = false,
): Promise<void> {
	return sendJSON("/admin/api/enrollments", "POST", {
		course_id: courseID,
		student_ids: studentIDs,
		policy,
		student_droppable: studentDroppable,
		accept,
		raise_capacity: raiseCapacity,
	})
}

// Removal is monotone: it can only shrink the violation set, so there
// is nothing to accept. The droppability bit binds students, not
// administrators.
export function removeEnrollments(
	courseID: EntityID,
	studentIDs: StudentID[],
): Promise<void> {
	return sendJSON("/admin/api/enrollments", "DELETE", {
		course_id: courseID,
		student_ids: studentIDs,
	})
}

// Imports and rollover.

export function importSpreadsheet(url: string, file: File): Promise<void> {
	const form = new FormData()
	form.set("spreadsheet", file)
	return sendForm(url, form)
}

// An enrollment file's dry run: every rule it would break, each with
// the row that raised it, and the rows naming a student or course that
// does not exist. Nothing is written.
export interface ImportViolation extends Violation {
	course_id: EntityID
}

export interface ImportSeat {
	course_id: EntityID
	student_id: StudentID
}

export interface EnrollmentImportCheck {
	violations: ImportViolation[]
	unknown: ImportSeat[]
}

const enrollmentImportURL = "/admin/api/enrollments/import"

// One field per list, a line per entry: the server parses at most 1000
// form parts, and a whole-school draft can name more rows than that.
function setList(form: FormData, name: string, values: string[]): void {
	if (values.length > 0) {
		form.set(name, values.join("\n"))
	}
}

export async function checkEnrollmentImport(
	file: File,
): Promise<EnrollmentImportCheck> {
	const form = new FormData()
	form.set("spreadsheet", file)
	form.set("check", "1")
	const found = await getJSON<EnrollmentImportCheck>(enrollmentImportURL, {
		method: "POST",
		body: form,
	})
	return {
		violations: asArray(found.violations),
		unknown: asArray(found.unknown),
	}
}

// drop, later and raiseCapacity name rows as "course_id:student_id":
// left out, left out and kept on the server to decide later, or kept
// with the course's capacity raised to fit them. accept names the
// violations the administrator chose to keep.
export async function commitEnrollmentImport(
	file: File,
	drop: string[],
	accept: string[],
	later: string[] = [],
	source: string = file.name,
	raiseCapacity: string[] = [],
): Promise<number> {
	const form = new FormData()
	form.set("spreadsheet", file)
	form.set("source", source)
	setList(form, "drop", drop)
	setList(form, "accept", accept)
	setList(form, "later", later)
	setList(form, "raise_capacity", raiseCapacity)
	if (later.length === 0) {
		await sendForm(enrollmentImportURL, form)
		return 0
	}
	const { kept } = await getJSON<{ kept: number }>(enrollmentImportURL, {
		method: "POST",
		body: form,
	})
	return kept
}

// A draft closed without deciding: nothing is placed, and every row
// but those dropped is kept on the server to resume. Resolves to how
// many rows were kept.
export async function holdEnrollmentImport(
	file: File,
	drop: string[],
	source: string = file.name,
): Promise<number> {
	const form = new FormData()
	form.set("spreadsheet", file)
	form.set("source", source)
	form.set("hold", "1")
	setList(form, "drop", drop)
	const { kept } = await getJSON<{ kept: number }>(enrollmentImportURL, {
		method: "POST",
		body: form,
	})
	return kept
}

export function discardPendingEnrollments(source: string): Promise<void> {
	return sendJSON("/admin/api/enrollments/pending", "DELETE", { source })
}

// The pending rows as an import file, so resuming them goes through the
// same check and draft as any upload. Always CSV, whatever the draft's
// own name: the server reads the format from the file name.
export function pendingAsFile(pending: PendingEnrollment[]): File {
	const lines = [
		"course_id,student_id,student_droppable,policy\n",
		...pending.map(
			(p): string =>
				`${p.course_id},${p.student_id},${String(p.student_droppable)},${p.policy}\n`,
		),
	]
	return new File([lines.join("")], "draft.csv", {
		type: "text/csv",
	})
}

export function clearSection(section: string): Promise<void> {
	return sendJSON(`/admin/api/data/${encodeURIComponent(section)}`, "DELETE")
}

// Where every student stands: their budget, their category spread, and
// each requirement group with whether it is met. A read model, not a
// computation — the rule is the database's and is asked, not restated.
export interface StudentStatus {
	student_id: StudentID
	grade_id: EntityID
	budgeted_periods_used: number
	max_budgeted_periods: number | null
	distinct_categories_used: number
	min_distinct_categories: number
	requirements: Array<{
		id: number
		min_period_count: number
		satisfied_periods: number
		met: boolean
	}>
	requirement_status: RequirementStatus
}

export async function fetchStudentStatus(): Promise<StudentStatus[]> {
	return asArray(
		await getJSON<StudentStatus[] | null>("/admin/api/students/status"),
	)
}
