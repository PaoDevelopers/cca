// Placing students into one course. One course, because that is the
// unit the database locks and judges as a whole — and because its batch
// order is significant: students compete for the same seats, and the
// ones named first win when the course fills.
import { placeEnrollments, type AdminStudent } from "@common/adminApi"
import { Button } from "@common/components/ui/button"
import { closeDialog } from "@common/components/ui/dialog"
import { Checkbox, Input, Label } from "@common/components/ui/input"
import { toast } from "@common/components/ui/toast"
import type { Course } from "@common/types"
import { useId, useMemo, useRef, useState, type ReactElement } from "react"
import { courseLabel } from "./enrollments"

interface Props {
	students: AdminStudent[]
	studentsReady: boolean
	courses: Course[]
	// Set when the form is opened from a course, which then needs no
	// course field.
	course?: Course
	busy: boolean
	// Placement can break every negotiable rule, so it goes through the
	// accept protocol rather than an override switch.
	runAccepting: (
		action: (accept: string[]) => Promise<void>,
	) => Promise<boolean>
}

function placeLabel(count: number): string {
	if (count === 0) return "Place students"
	return `Place ${String(count)} ${count === 1 ? "student" : "students"}`
}

export function EnrollmentForm({
	students,
	studentsReady,
	courses,
	course: fixedCourse,
	busy,
	runAccepting,
}: Props): ReactElement {
	const uid = useId()
	const form = useRef<HTMLFormElement>(null)
	const studentInput = useRef<HTMLInputElement>(null)
	const [selectedIDs, setSelectedIDs] = useState<string[]>([])
	const [studentText, setStudentText] = useState("")
	const [notice, setNotice] = useState("")
	const [courseText, setCourseText] = useState("")
	// The two policy bits, chosen independently. The old three-valued
	// type could not say "the student's own committed pick"; these can.
	const [droppable, setDroppable] = useState(true)
	const [budgeted, setBudgeted] = useState(false)
	const studentByID = useMemo(
		(): Map<string, AdminStudent> =>
			new Map(
				students.map((s): [string, AdminStudent] => [
					s.id.toLowerCase(),
					s,
				]),
			),
		[students],
	)
	const courseByID = useMemo(
		(): Map<string, Course> =>
			new Map(courses.map((c): [string, Course] => [c.id, c])),
		[courses],
	)
	const courseID = fixedCourse?.id ?? courseText.trim()
	const courseName = fixedCourse?.name ?? courseByID.get(courseID)?.name

	function lookup(token: string): AdminStudent | undefined {
		const key = token.toLowerCase()
		return (
			studentByID.get(key) ??
			(/^\d+$/.test(key) ? studentByID.get(`s${key}`) : undefined)
		)
	}

	function queue(ids: string[]): void {
		// De-duplicated but not sorted: a student keeps the position they
		// were first typed in, which is the order seats are handed out in.
		setSelectedIDs((previous): string[] => [
			...new Set([...previous, ...ids]),
		])
		setNotice(
			ids.every((id): boolean => selectedIDs.includes(id))
				? "Already selected."
				: "",
		)
		setStudentText("")
		studentInput.current?.focus()
	}

	function addTyped(): void {
		const text = studentText.trim()
		if (!studentsReady || text === "") return
		const named = students.filter(
			(s): boolean => s.name.toLowerCase() === text.toLowerCase(),
		)
		const byName = named.length === 1 ? named[0] : undefined
		const tokens = byName ? [byName.id] : text.split(/[\s,]+/)
		const ids: string[] = []
		const unknown: string[] = []
		for (const token of tokens) {
			const student = lookup(token)
			if (student) ids.push(student.id)
			else unknown.push(token)
		}
		if (unknown.length > 0) {
			setNotice(
				`Check these student numbers and press Enter again: ${unknown.join(", ")}`,
			)
		} else {
			queue(ids)
		}
	}

	return (
		<form
			ref={form}
			className="flex flex-col gap-3"
			onSubmit={(event): void => {
				event.preventDefault()
				if (studentText.trim() !== "") {
					setNotice(
						`Press Enter to add “${studentText.trim()}”, or clear the student box.`,
					)
					studentInput.current?.focus()
					return
				}
				const ids = selectedIDs
				if (ids.length === 0 || courseID === "") return
				void runAccepting((accept): Promise<void> =>
					placeEnrollments(
						courseID,
						ids,
						droppable,
						budgeted,
						accept,
					),
				).then((ok): void => {
					if (!ok) return
					toast(
						`Placed ${String(ids.length)} ${ids.length === 1 ? "student" : "students"} in ${courseName ?? courseID}.`,
					)
					setSelectedIDs([])
					setCourseText("")
					setNotice("")
					if (form.current) closeDialog(form.current, "placed")
				})
			}}
		>
			<div className="flex flex-wrap items-start gap-3">
				<div className="flex min-w-64 flex-1 flex-col gap-2">
					<Label htmlFor={`${uid}-students`}>Students</Label>
					<Input
						ref={studentInput}
						id={`${uid}-students`}
						type="text"
						list={`${uid}-student-options`}
						autoComplete="off"
						value={studentText}
						placeholder="First name, surname or student numbers"
						aria-describedby={`${uid}-hint`}
						onChange={(event): void => {
							const value = event.currentTarget.value
							const native = event.nativeEvent
							// A picked option arrives whole; typing arrives a
							// key at a time and can pass through another
							// student's number on the way.
							const picked =
								!(native instanceof InputEvent) ||
								native.inputType === "insertReplacementText"
							const student = picked
								? studentByID.get(value.toLowerCase())
								: undefined
							if (student) {
								queue([student.id])
							} else {
								setStudentText(value)
								setNotice("")
							}
						}}
						onKeyDown={(event): void => {
							if (
								event.key === "Enter" &&
								!event.nativeEvent.isComposing
							) {
								event.preventDefault()
								addTyped()
							}
						}}
					/>
					<datalist id={`${uid}-student-options`}>
						{students.map((s): ReactElement => (
							<option
								key={s.id}
								value={s.id}
								label={`${s.name} · ${s.grade_id}`}
							/>
						))}
					</datalist>
					<p
						id={`${uid}-hint`}
						className="text-sm text-muted-foreground"
					>
						Press Enter to add a student. For several, paste their
						numbers separated by spaces or commas.
					</p>
				</div>
				{fixedCourse === undefined && (
					<div className="flex flex-col gap-2">
						<Label htmlFor={`${uid}-course`}>Course</Label>
						<Input
							id={`${uid}-course`}
							type="text"
							list={`${uid}-courses`}
							value={courseText}
							required
							onChange={(event): void => {
								setCourseText(event.currentTarget.value)
							}}
						/>
						<datalist id={`${uid}-courses`}>
							{courses.map((c) => (
								<option key={c.id} value={c.id}>
									{courseLabel(courseByID, c.id, c.name)}
								</option>
							))}
						</datalist>
					</div>
				)}
			</div>
			{!studentsReady && (
				<p role="status" className="text-sm text-muted-foreground">
					Loading students…
				</p>
			)}
			<p role="status" className="text-sm empty:hidden">
				{notice}
			</p>
			{selectedIDs.length > 0 && (
				<ol
					aria-label="Selected students"
					className="divide-y rounded-md border"
				>
					{selectedIDs.map((id): ReactElement => {
						const s = studentByID.get(id.toLowerCase())
						return (
							<li
								key={id}
								className="flex items-center justify-between gap-2 py-1 pr-1 pl-3 text-sm"
							>
								<span>
									<span className="font-medium">
										{s?.name ?? id}
									</span>{" "}
									<span className="text-muted-foreground">
										· {id} · {s?.grade_id}
									</span>
								</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									aria-label={`Remove ${s?.name ?? id}`}
									onClick={(): void => {
										setSelectedIDs((previous): string[] =>
											previous.filter(
												(value): boolean =>
													value !== id,
											),
										)
									}}
								>
									Remove
								</Button>
							</li>
						)
					})}
				</ol>
			)}
			<div className="flex flex-wrap items-center gap-3">
				<Label className="h-9">
					<Checkbox
						checked={droppable}
						onChange={(event): void => {
							setDroppable(event.currentTarget.checked)
						}}
					/>
					Student may drop
				</Label>
				<Label className="h-9">
					<Checkbox
						checked={budgeted}
						onChange={(event): void => {
							setBudgeted(event.currentTarget.checked)
						}}
					/>
					Counts toward their budget
				</Label>
				<div
					className={
						fixedCourse === undefined
							? "flex gap-2"
							: "flex w-full justify-end gap-2"
					}
				>
					{fixedCourse !== undefined && (
						<Button
							type="button"
							variant="outline"
							size="default"
							onClick={(event): void => {
								closeDialog(event.currentTarget, "cancel")
							}}
						>
							Cancel
						</Button>
					)}
					<Button
						size="default"
						disabled={
							busy || !studentsReady || selectedIDs.length === 0
						}
					>
						{placeLabel(selectedIDs.length)}
					</Button>
				</div>
			</div>
		</form>
	)
}
