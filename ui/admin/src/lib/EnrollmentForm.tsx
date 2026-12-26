// Placing students into one course. One course, because that is the
// unit the database locks and judges as a whole — and because its batch
// order is significant: students compete for the same seats, and the
// ones named first win when the course fills.
import { placeEnrollments, type AdminStudent } from "@common/adminApi"
import { Button } from "@common/components/ui/button"
import { Combobox, type ComboboxOption } from "@common/components/ui/combobox"
import { closeDialog } from "@common/components/ui/dialog"
import { Checkbox, Label, NativeSelect } from "@common/components/ui/input"
import { toast } from "@common/components/ui/toast"
import {
	enrollmentPolicies,
	type Course,
	type Enrollment,
	type EnrollmentPolicy,
} from "@common/types"
import { useId, useMemo, useRef, useState, type ReactElement } from "react"

interface Props {
	students: AdminStudent[]
	enrollments: Enrollment[]
	// Students and enrollments have both arrived.
	studentsReady: boolean
	courses: Course[]
	// Set when the form is opened from a course, which then needs no
	// course field.
	course?: Course
	busy: boolean
	// Placement can break every negotiable rule, so it goes through the
	// accept protocol rather than an override switch — and offers to
	// raise capacity when the course is full.
	runPlacing: (
		action: (accept: string[], raiseCapacity: boolean) => Promise<void>,
	) => Promise<boolean>
}

function placeLabel(count: number): string {
	if (count === 0) return "Place students"
	return `Place ${String(count)} ${count === 1 ? "student" : "students"}`
}

export function EnrollmentForm({
	students,
	enrollments,
	studentsReady,
	courses,
	course: fixedCourse,
	busy,
	runPlacing,
}: Props): ReactElement {
	const uid = useId()
	const form = useRef<HTMLFormElement>(null)
	const studentInput = useRef<HTMLInputElement>(null)
	const [selectedIDs, setSelectedIDs] = useState<string[]>([])
	const [studentText, setStudentText] = useState("")
	const [notice, setNotice] = useState("")
	const [courseText, setCourseText] = useState("")
	// Staff placements default to "Admin added".
	const [policy, setPolicy] = useState<EnrollmentPolicy>("Admin added")
	const [droppable, setDroppable] = useState(true)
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
	// Placing one of these would fail the whole batch on the primary key.
	const enrolledIDs = useMemo(
		(): Set<string> =>
			new Set(
				enrollments
					.filter((e): boolean => e.course_id === courseID)
					.map((e): string => e.student_id),
			),
		[enrollments, courseID],
	)
	const studentOptions = useMemo(
		(): ComboboxOption[] =>
			students.map((s): ComboboxOption => {
				const enrolled = enrolledIDs.has(s.id)
				return {
					value: s.id,
					label: s.name,
					hints: enrolled
						? [s.id, s.grade_id, "Already enrolled"]
						: [s.id, s.grade_id],
					disabled: enrolled || selectedIDs.includes(s.id),
				}
			}),
		[students, enrolledIDs, selectedIDs],
	)
	const courseOptions = useMemo(
		(): ComboboxOption[] =>
			courses.map((c): ComboboxOption => ({
				value: c.id,
				label: c.name,
				hints: [c.id, c.teacher],
			})),
		[courses],
	)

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
		if (named.length > 1) {
			setNotice(
				`${String(named.length)} students are called “${text}”. Pick one from the list.`,
			)
			return
		}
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
			return
		}
		const enrolled = ids.filter((id): boolean => enrolledIDs.has(id))
		const fresh = ids.filter((id): boolean => !enrolledIDs.has(id))
		if (fresh.length > 0) queue(fresh)
		if (enrolled.length > 0) {
			setNotice(
				`Already enrolled in ${courseName ?? courseID}, so not added: ${enrolled.join(", ")}`,
			)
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
				void runPlacing((accept, raiseCapacity): Promise<void> =>
					placeEnrollments(
						courseID,
						ids,
						policy,
						droppable,
						accept,
						raiseCapacity,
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
					<Combobox
						ref={studentInput}
						id={`${uid}-students`}
						options={studentOptions}
						value={studentText}
						placeholder="First name, surname or student numbers"
						aria-describedby={`${uid}-hint`}
						onValueChange={(value): void => {
							setStudentText(value)
							setNotice("")
						}}
						onPick={(option): void => {
							queue([option.value])
						}}
						onEnter={addTyped}
					/>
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
						<Combobox
							id={`${uid}-course`}
							options={courseOptions}
							value={courseText}
							required
							onValueChange={setCourseText}
							onPick={(option): void => {
								setCourseText(option.value)
							}}
						/>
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
									{enrolledIDs.has(id) && (
										<span className="text-destructive">
											{" "}
											· Already enrolled
										</span>
									)}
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
				<Label htmlFor={`${uid}-policy`}>Policy</Label>
				<NativeSelect
					id={`${uid}-policy`}
					className="h-9 w-auto"
					value={policy}
					onChange={(event): void => {
						setPolicy(event.currentTarget.value as EnrollmentPolicy)
					}}
				>
					{enrollmentPolicies.map((option) => (
						<option key={option} value={option}>
							{option}
						</option>
					))}
				</NativeSelect>
				<Label className="h-9">
					<Checkbox
						checked={droppable}
						onChange={(event): void => {
							setDroppable(event.currentTarget.checked)
						}}
					/>
					Student may drop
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
							busy ||
							!studentsReady ||
							selectedIDs.length === 0 ||
							// A queued student this course already holds fails
							// the whole batch, so they must be removed first.
							selectedIDs.some((id): boolean =>
								enrolledIDs.has(id),
							)
						}
					>
						{placeLabel(selectedIDs.length)}
					</Button>
				</div>
			</div>
		</form>
	)
}
