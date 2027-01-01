import {
	approveRequirementAdjustment,
	deleteStudent,
	setRequirementAdjustment,
	startStudentSession,
	upsertStudents,
	type AdminStudent,
} from "@common/adminApi"
import { filterByCel, useCelParser, type FilterMode } from "@common/cel"
import { RequirementsFilter } from "./RequirementsFilter"
import { Button } from "@common/components/ui/button"
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@common/components/ui/table"
import { Checkbox } from "@common/components/ui/input"
import { toast } from "@common/components/ui/toast"
import { matchesFilter } from "@common/filter"
import {
	requirementStatuses,
	type LegalSex,
	type RequirementStatus,
} from "@common/types"
import {
	startTransition,
	useDeferredValue,
	useEffect,
	useState,
	type ReactElement,
	type ReactNode,
} from "react"
import { DataTools } from "./DataTools"
import { useAdminData } from "./data"
import { FilterBar } from "./FilterBar"
import { SortableHead, sortRows, type Sort } from "./sorting"
import { StudentEditor } from "./StudentEditor"
import { StudentRow } from "./StudentRow"
import {
	copyStudentAddresses,
	coursesByStudent,
	statusByStudent,
	studentCelContext,
} from "./students"

interface Props {
	// The route's ?q=, owned by the shell so the box and the URL stay
	// one value.
	filter: string
	setFilter: (filter: string) => void
}

const sexes: LegalSex[] = ["F", "M", "X"]

type SortKey = "id" | "name" | "grade" | "sex" | "budget" | "requirements"
const columns: Array<{ key: SortKey; label: string }> = [
	{ key: "id", label: "ID" },
	{ key: "name", label: "Name" },
	{ key: "grade", label: "Grade" },
	{ key: "sex", label: "Legal sex" },
	{ key: "budget", label: "Budget" },
	{ key: "requirements", label: "Requirements" },
]

// How the filter box spells a status: its terms are split on spaces.
const statusTerm = (status: RequirementStatus): string =>
	status.replace(" ", "-")

// The filter box's term for one of the Requirements selector's options.
const requirementsTerm = new RegExp(
	`(?:^|\\s)requirements:(${requirementStatuses.map(statusTerm).join("|")})(?=\\s|$)`,
	"i",
)

export function StudentsPage({ filter, setFilter }: Props): ReactElement {
	const data = useAdminData()

	useEffect((): void => {
		data.want("students", "grades", "courses", "periods", "enrollments")
	}, [data])

	// The student whose weekly schedule is expanded under their row.
	const [scheduleFor, setScheduleFor] = useState<string | null>(null)
	const [mode, setMode] = useState<FilterMode>("simple")
	useCelParser(mode)
	const [requirements, setRequirements] = useState("")
	// The student in the Sheet: "new" to add one, an id to edit, null
	// when it is closed.
	const [editing, setEditing] = useState<string | null>(null)
	// null keeps the server's order.
	const [sort, setSortNow] = useState<Sort<SortKey> | null>(null)
	// A roster is hundreds of rows, and re-rendering them is what makes
	// a keystroke or a sort feel slow. Both render in the background, so
	// the box and the header answer at once and the rows follow.
	const query = useDeferredValue(filter)
	const setSort = (next: Sort<SortKey> | null): void => {
		startTransition((): void => {
			setSortNow(next)
		})
	}
	// The first screenful paints at once and the rest follows, rather
	// than the page staying blank until every row is laid out.
	const ready = data.ready(
		"students",
		"grades",
		"courses",
		"periods",
		"enrollments",
	)
	const [selected, setSelected] = useState<Set<string>>(new Set())
	const [allRows, setAllRows] = useState(false)
	useEffect((): void => {
		if (ready) {
			startTransition((): void => {
				setAllRows(true)
			})
		}
	}, [ready])

	if (!ready) {
		return (
			<Section>
				<p className="text-muted-foreground">Loading…</p>
			</Section>
		)
	}

	const gradeIDs = data.grades.map((g): string => g.id)

	const run = (action: () => Promise<void>): Promise<boolean> =>
		data.run(action, "students")

	// Changing a student's grade or legal sex can invalidate the
	// placements they already hold, so an edit goes through the accept
	// protocol. Changing only their name cannot, and the server re-judges
	// nothing in that case — which is why re-importing an unchanged
	// roster never resurfaces an accepted placement.
	const runAccepting = (
		action: (accept: string[]) => Promise<void>,
	): Promise<boolean> => data.runAccepting(action, "students", "enrollments")

	// Sign in as a student and look at their page.
	//
	// The tab is opened on the click itself, before anything is awaited:
	// a window.open that happens after a fetch resolves is a pop-up as
	// far as the browser is concerned, and is blocked. So it opens blank,
	// and is pointed at the student area once the cookie is actually set
	// — or closed again if minting was refused, rather than left sitting
	// on a blank page.
	//
	// Only the student cookie is written, so this tab keeps its
	// administrator session and nothing here has to be signed into again
	// afterwards.
	const impersonate = (id: string): void => {
		const tab = window.open("", "_blank")
		if (tab === null) {
			data.report(
				new Error(
					`Allow pop-ups for this site to open the student view of ${id}.`,
				),
				"Could not open a tab",
			)
			return
		}
		// No resources are named: this changes nothing in the database,
		// so there is nothing on this page to reload.
		void data
			.run(() => startStudentSession(id))
			.then((ok): void => {
				if (ok) {
					tab.location.replace("/student/")
				} else {
					tab.close()
				}
			})
	}

	const coursesOf = coursesByStudent(data.courses, data.enrollments)
	const statusOf = statusByStudent(data.studentStatus)

	const requirementsOf = (id: string): RequirementStatus =>
		statusOf.get(id)?.requirement_status ?? "OK"

	// "2/4 periods", or just the count when the grade has no cap.
	const budgetText = (id: string): string => {
		const status = statusOf.get(id)
		if (status === undefined) {
			return ""
		}
		return status.max_budgeted_periods === null
			? String(status.budgeted_periods_used)
			: `${String(status.budgeted_periods_used)}/${String(status.max_budgeted_periods)}`
	}

	const celResult =
		mode === "cel"
			? filterByCel(query, data.students, (s) =>
					studentCelContext(
						s,
						coursesOf.get(s.id) ?? [],
						statusOf.get(s.id),
					),
				)
			: { rows: data.students, error: null, unfiltered: false }

	const matches =
		mode === "cel"
			? celResult.rows
			: data.students.filter((s): boolean =>
					matchesFilter(query, {
						id: { exact: s.id },
						name: s.name,
						grade: { exact: s.grade_id },
						sex: s.legal_sex,
						requirements: {
							exact: statusTerm(requirementsOf(s.id)),
						},
					}),
				)

	const filtered =
		requirements === ""
			? matches
			: matches.filter((s) => requirementsOf(s.id) === requirements)

	// The home page links here with the term in the box, so the selector
	// shows it, and takes it out of the box once another option is picked.
	const typed =
		mode === "simple"
			? requirementsTerm.exec(filter)?.[1]?.toLowerCase()
			: undefined
	const typedRequirements =
		requirementStatuses.find(
			(status) => statusTerm(status).toLowerCase() === typed,
		) ?? ""
	const chooseRequirements = (next: string): void => {
		setRequirements(next)
		if (typed !== undefined) {
			setFilter(filter.replace(requirementsTerm, "").trim())
		}
	}

	const sortValue = (s: AdminStudent, key: SortKey): string | number => {
		switch (key) {
			case "id":
				return s.id
			case "name":
				return s.name
			case "grade":
				return s.grade_id
			case "sex":
				return s.legal_sex
			case "budget":
				return statusOf.get(s.id)?.budgeted_periods_used ?? 0
			case "requirements":
				return requirementsOf(s.id)
		}
	}

	const sorted = sortRows(filtered, sort, sortValue)
	const shown = allRows ? sorted : sorted.slice(0, 50)

	const selectedIDs = data.students
		.filter((s) => selected.has(s.id))
		.map((s) => s.id)
	const bulkUnavailable = query !== filter || celResult.unfiltered
	function select(ids: string[], checked: boolean): void {
		setSelected((previous) => {
			const next = new Set(previous)
			for (const id of ids) {
				if (checked) {
					next.add(id)
				} else {
					next.delete(id)
				}
			}
			return next
		})
	}

	// The listed students, not every student: an administrator who has
	// filtered to one grade means that grade.
	const copyAddresses = (): Promise<void> =>
		copyStudentAddresses(
			filtered.map((s): string => s.id),
			(err, fallback): void => {
				data.report(err, fallback)
			},
		)

	const editingStudent =
		editing === null || editing === "new"
			? null
			: (data.students.find((s): boolean => s.id === editing) ?? null)

	return (
		<Section
			actions={
				<Button
					size="sm"
					onClick={(): void => {
						setEditing("new")
					}}
				>
					Add student
				</Button>
			}
		>
			<DataTools
				section="students"
				exportHref="/admin/api/students/export"
				importAction="/admin/api/students/import"
				busy={data.busy}
				run={run}
				extra={
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={filtered.length === 0 || bulkUnavailable}
						onClick={(): void => {
							void copyAddresses()
						}}
					>
						Copy students’ email addresses (filtered)
					</Button>
				}
			/>
			<FilterBar
				extra={
					<RequirementsFilter
						value={requirements || typedRequirements}
						onChange={chooseRequirements}
					/>
				}
				query={filter}
				onQuery={setFilter}
				mode={mode}
				onMode={setMode}
				error={mode === "cel" ? celResult.error : null}
				summary={
					filtered.length === data.students.length
						? `${String(data.students.length)} students`
						: `${String(filtered.length)} of ${String(data.students.length)} students shown`
				}
				fields={{
					id: "student ID (exact)",
					name: "student name",
					grade: "year group (exact)",
					sex: "legal sex (F, M, X)",
					requirements:
						"requirements (OK, Unsatisfied, Manual-OK, Verify)",
				}}
				celFields={{
					id: "student ID",
					name: "student name",
					grade: "year group",
					legal_sex: "F, M, or X",
					requirements: "OK, Unsatisfied, Manual OK, or Verify",
					budgeted_periods: "budgeted periods used (number)",
					max_budgeted_periods: "their cap, or null for none",
					course_ids: "list of enrolled course IDs",
					categories: "list of distinct categories enrolled in",
					period_count: "periods occupied (number)",
					enrollment_count: "number of enrollments",
				}}
				celExample={'grade == "Y9" && requirements == "Unsatisfied"'}
			/>

			{selectedIDs.length > 0 && (
				<div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
					<span>{selectedIDs.length} selected across filters</span>
					<Button
						size="sm"
						variant="outline"
						disabled={bulkUnavailable}
						onClick={() => {
							void copyStudentAddresses(
								selectedIDs,
								(err, fallback) => data.report(err, fallback),
							)
						}}
					>
						Copy selected student emails
					</Button>
					<Button
						size="sm"
						variant="ghost"
						onClick={() => setSelected(new Set())}
					>
						Clear selection
					</Button>
				</div>
			)}
			<Table>
				<TableHeader>
					<TableRow className="hover:bg-transparent">
						<TableHead scope="col">
							<Checkbox
								aria-label="Select all filtered students"
								disabled={
									bulkUnavailable || filtered.length === 0
								}
								checked={
									filtered.length > 0 &&
									filtered.every((s) => selected.has(s.id))
								}
								onChange={(event) =>
									select(
										filtered.map((s) => s.id),
										event.currentTarget.checked,
									)
								}
							/>
						</TableHead>
						{columns.map(({ key, label }) => (
							<SortableHead
								key={key}
								column={key}
								label={label}
								sort={sort}
								onSort={setSort}
							/>
						))}
						<TableHead scope="col">Actions</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{shown.length === 0 ? (
						<TableRow>
							<TableCell
								colSpan={8}
								className="text-muted-foreground"
							>
								{data.students.length === 0
									? "No students yet."
									: "No students match your filter."}
							</TableCell>
						</TableRow>
					) : (
						shown.map((student) => (
							<StudentRow
								key={student.id}
								student={student}
								selected={selected.has(student.id)}
								onselect={(checked) =>
									select([student.id], checked)
								}
								busy={data.busy}
								courses={data.courses}
								enrollments={data.enrollments}
								periods={data.periodIDs}
								budget={budgetText(student.id)}
								requirements={requirementsOf(student.id)}
								scheduleOpen={scheduleFor === student.id}
								onedit={(): void => {
									setEditing(student.id)
								}}
								ondelete={(): void => {
									void run(() =>
										deleteStudent(student.id),
									).then((ok): void => {
										if (ok) {
											toast(`Deleted ${student.id}.`)
										}
									})
								}}
								onimpersonate={(): void => {
									impersonate(student.id)
								}}
								ontoggleschedule={(): void => {
									setScheduleFor((open) =>
										open === student.id ? null : student.id,
									)
								}}
							/>
						))
					)}
				</TableBody>
			</Table>

			{editing !== null &&
				(editing === "new" || editingStudent !== null) && (
					<StudentEditor
						// A fresh editor, and a fresh draft, per student.
						key={editing}
						student={editingStudent}
						gradeIDs={gradeIDs}
						sexes={sexes}
						budget={
							editingStudent === null
								? ""
								: budgetText(editingStudent.id)
						}
						requirements={
							editingStudent === null
								? "OK"
								: requirementsOf(editingStudent.id)
						}
						busy={data.busy}
						onclose={(): void => {
							setEditing(null)
						}}
						onmanualok={(id, notes): Promise<boolean> =>
							run(async (): Promise<void> => {
								await approveRequirementAdjustment(
									id,
									notes.trim(),
								)
								toast(`Marked ${id} as manual OK.`)
							})
						}
						onsave={(draft, adjustment): void => {
							// The same upsert the import uses: adding a student
							// and correcting one are the same intention.
							void runAccepting(async (accept): Promise<void> => {
								await upsertStudents([draft], accept)
								if (adjustment !== null) {
									await setRequirementAdjustment(
										draft.id,
										adjustment.adjusted,
										adjustment.notes.trim(),
									)
								}
								setEditing(null)
								toast(
									editing === "new"
										? `Added ${draft.id}.`
										: `Saved ${draft.id}.`,
								)
							})
						}}
					/>
				)}
		</Section>
	)
}

// The heading is also where the data layer can put the focus when the
// control that started a write no longer exists, hence tabIndex.
function Section({
	actions,
	children,
}: {
	actions?: ReactElement
	children: ReactNode
}): ReactElement {
	return (
		<section
			aria-labelledby="students-heading"
			className="flex flex-col gap-4"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2
					id="students-heading"
					tabIndex={-1}
					className="text-xl font-semibold tracking-tight outline-none"
				>
					Students
				</h2>
				{actions !== undefined && (
					<div className="flex flex-wrap items-center gap-2">
						{actions}
					</div>
				)}
			</div>
			{children}
		</section>
	)
}
