// Placing students into one course. One course, because that is the
// unit the database locks and judges as a whole — and because its batch
// order is significant: students compete for the same seats, and the
// ones named first win when the course fills.
import { placeEnrollments, type AdminStudent } from "@common/adminApi"
import { capacityLabel } from "@common/capacity"
import { Button } from "@common/components/ui/button"
import { Checkbox, Input, Label } from "@common/components/ui/input"
import { toast } from "@common/components/ui/toast"
import type { Course } from "@common/types"
import { useId, useMemo, useRef, useState, type ReactElement } from "react"

interface Props {
	students: AdminStudent[]
	studentsReady: boolean
	courses: Course[]
	busy: boolean
	// Placement can break every negotiable rule, so it goes through the
	// accept protocol rather than an override switch.
	runAccepting: (
		action: (accept: string[]) => Promise<void>,
	) => Promise<boolean>
}

function matchesWords(query: string, fields: string[]): boolean {
	const text = fields.join(" ").toLowerCase()
	return query
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.every((word): boolean => text.includes(word))
}

function placeLabel(count: number): string {
	if (count === 0) return "Place students"
	return `Place ${String(count)} ${count === 1 ? "student" : "students"}`
}

function CourseSummary({ course }: { course: Course }): ReactElement {
	return (
		<span className="flex flex-col gap-1 text-left">
			<strong>{course.name}</strong>
			<span className="text-sm font-normal text-muted-foreground">
				{course.teacher} ({course.current_students}/
				{capacityLabel(course.max_students)}) · {course.id}
			</span>
		</span>
	)
}

export function EnrollmentForm({
	students,
	studentsReady,
	courses,
	busy,
	runAccepting,
}: Props): ReactElement {
	const uid = useId()
	const popupClass =
		"absolute inset-x-0 top-full z-40 mt-1 max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain rounded-md border bg-background shadow-lg"
	const studentInput = useRef<HTMLInputElement>(null)
	const [selectedIDs, setSelectedIDs] = useState<string[]>([])
	const [studentSearch, setStudentSearch] = useState("")
	const [notice, setNotice] = useState("")
	const [courseSearch, setCourseSearch] = useState("")
	const [courseID, setCourseID] = useState("")
	const [showCourses, setShowCourses] = useState(false)
	const [showStudents, setShowStudents] = useState(false)
	const courseInput = useRef<HTMLInputElement>(null)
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
	const course = courses.find((c): boolean => c.id === courseID)
	const matchingCourses = showCourses
		? courses.filter((c): boolean =>
				matchesWords(courseSearch, [c.name, c.teacher, c.id]),
			)
		: []
	const tokens = studentSearch
		.trim()
		.split(/[\s,]+/)
		.filter(Boolean)
	const exactStudent = (token: string): AdminStudent | undefined => {
		const key = token.toLowerCase()
		return (
			studentByID.get(key) ??
			(/^\d+$/.test(key) ? studentByID.get(`s${key}`) : undefined)
		)
	}
	const batch =
		tokens.length > 1 &&
		(studentSearch.includes(",") ||
			tokens.some(
				(t): boolean => exactStudent(t) !== undefined || /\d/.test(t),
			))
	const matches =
		tokens.length && !batch
			? students.filter((s): boolean =>
					matchesWords(studentSearch, [s.name, s.id]),
				)
			: []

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
		setStudentSearch("")
		studentInput.current?.focus()
	}

	function confirmStudents(): void {
		if (!studentsReady || !tokens.length) return
		if (batch) {
			const ids: string[] = []
			const unknown: string[] = []
			for (const token of tokens) {
				const student = exactStudent(token)
				if (student) ids.push(student.id)
				else unknown.push(token)
			}
			if (unknown.length)
				setNotice(
					`Check these student numbers and press Enter again: ${unknown.join(", ")}`,
				)
			else queue(ids)
			return
		}
		const exact = exactStudent(tokens.join(" "))
		const exactNames = matches.filter(
			(s): boolean =>
				s.name.toLowerCase() === studentSearch.trim().toLowerCase(),
		)
		const onlyMatch = matches.length === 1 ? matches[0] : undefined
		const found =
			exact ?? (exactNames.length === 1 ? exactNames[0] : onlyMatch)
		if (found) queue([found.id])
		else if (matches.length) setNotice("Choose the correct student below.")
	}

	function chooseCourse(chosen: Course): void {
		setCourseID(chosen.id)
		setCourseSearch(chosen.name)
		courseInput.current?.focus()
		setShowCourses(false)
	}

	const canPlace =
		!busy && studentsReady && selectedIDs.length > 0 && course !== undefined

	return (
		<form
			className="grid items-start gap-5 lg:grid-cols-2"
			onSubmit={(event): void => {
				event.preventDefault()
				if (!canPlace) return
				if (studentSearch.trim() !== "") {
					setNotice(
						`Press Enter to add “${studentSearch.trim()}”, or clear the student box.`,
					)
					studentInput.current?.focus()
					return
				}
				void runAccepting((accept): Promise<void> =>
					placeEnrollments(
						course.id,
						selectedIDs,
						droppable,
						budgeted,
						accept,
					),
				).then((ok): void => {
					if (!ok) return
					toast(
						`Placed ${String(selectedIDs.length)} in ${course.name}.`,
					)
					setSelectedIDs([])
					setCourseID("")
					setCourseSearch("")
					setShowCourses(false)
					setNotice("")
				})
			}}
		>
			<div className="min-w-0 space-y-2">
				<Label htmlFor={`${uid}-students`}>Students</Label>
				<div
					className="relative"
					onBlur={(event): void => {
						if (!event.currentTarget.contains(event.relatedTarget))
							setShowStudents(false)
					}}
					onKeyDown={(event): void => {
						if (
							event.key === "Escape" &&
							!event.nativeEvent.isComposing
						) {
							event.preventDefault()
							studentInput.current?.focus()
							setShowStudents(false)
						}
					}}
				>
					<Input
						ref={studentInput}
						id={`${uid}-students`}
						type="search"
						value={studentSearch}
						placeholder="First name, surname or student numbers"
						aria-describedby={`${uid}-hint`}
						onFocus={(): void => setShowStudents(true)}
						onClick={(): void => setShowStudents(true)}
						onChange={(event): void => {
							setShowStudents(true)
							setStudentSearch(event.currentTarget.value)
							setNotice("")
						}}
						onKeyDown={(event): void => {
							if (
								event.key === "Enter" &&
								!event.nativeEvent.isComposing
							) {
								event.preventDefault()
								confirmStudents()
							}
						}}
					/>
					{showStudents &&
						studentsReady &&
						studentSearch.trim() !== "" &&
						!batch && (
							<div className={`${popupClass} border-teal-500`}>
								{matches.length ? (
									<ul
										aria-label="Matching students"
										className="divide-y divide-teal-200 dark:divide-teal-800"
									>
										{matches.map((s): ReactElement => (
											<li key={s.id}>
												<button
													type="button"
													disabled={selectedIDs.includes(
														s.id,
													)}
													onClick={(): void =>
														queue([s.id])
													}
													className="block w-full px-3 py-2 text-left hover:bg-teal-50 focus-visible:bg-teal-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-600 disabled:opacity-50 dark:hover:bg-teal-950 dark:focus-visible:bg-teal-950"
												>
													<strong className="block text-base">
														{s.name}
													</strong>
													<span className="text-sm text-muted-foreground">
														{s.id} · {s.grade_id}
													</span>
												</button>
											</li>
										))}
									</ul>
								) : (
									<p className="p-3">No matching students.</p>
								)}
							</div>
						)}
				</div>
				<p id={`${uid}-hint`} className="text-sm text-muted-foreground">
					Press Enter to add a student. For several, paste their
					numbers separated by spaces or commas.
				</p>
				{!studentsReady && <p role="status">Loading students…</p>}
				<p role="status">{notice}</p>
				{selectedIDs.length > 0 && (
					<ol
						aria-label="Selected students"
						className="divide-y rounded-md border px-3"
					>
						{selectedIDs.map((id): ReactElement => {
							const s = studentByID.get(id.toLowerCase())
							return (
								<li
									key={id}
									className="flex items-center justify-between gap-2 py-1"
								>
									<span>
										<strong>{s?.name ?? id}</strong> · {id}{" "}
										· {s?.grade_id}
									</span>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										aria-label={`Remove ${s?.name ?? id}`}
										onClick={(): void =>
											setSelectedIDs(
												(previous): string[] =>
													previous.filter(
														(value): boolean =>
															value !== id,
													),
											)
										}
									>
										Remove
									</Button>
								</li>
							)
						})}
					</ol>
				)}
			</div>
			<div className="min-w-0 space-y-4 lg:border-l lg:pl-5">
				<div className="w-full space-y-2">
					<Label htmlFor={`${uid}-course`}>Course</Label>
					<div
						className="relative"
						onBlur={(event): void => {
							if (
								!event.currentTarget.contains(
									event.relatedTarget,
								)
							)
								setShowCourses(false)
						}}
						onKeyDown={(event): void => {
							if (
								event.key === "Escape" &&
								!event.nativeEvent.isComposing
							) {
								event.preventDefault()
								courseInput.current?.focus()
								setShowCourses(false)
							}
						}}
					>
						<Input
							ref={courseInput}
							id={`${uid}-course`}
							type="search"
							placeholder="Search by activity name, teacher or ID"
							value={courseSearch}
							onClick={(): void => setShowCourses(true)}
							onFocus={(): void => setShowCourses(true)}
							onChange={(event): void => {
								setCourseSearch(event.currentTarget.value)
								setCourseID("")
								setShowCourses(true)
							}}
							onKeyDown={(event): void => {
								if (event.nativeEvent.isComposing) return
								if (event.key === "Enter") {
									event.preventDefault()
									const found =
										matchingCourses.find(
											(c): boolean =>
												c.id.toLowerCase() ===
												courseSearch
													.trim()
													.toLowerCase(),
										) ??
										(matchingCourses.length === 1
											? matchingCourses[0]
											: undefined)
									if (found) chooseCourse(found)
								}
							}}
						/>
						{showCourses && (
							<div className={popupClass}>
								{matchingCourses.length ? (
									<ul className="divide-y">
										{matchingCourses.map(
											(c): ReactElement => (
												<li key={c.id}>
													<button
														type="button"
														className="w-full px-3 py-2 hover:bg-accent focus-visible:bg-accent"
														onClick={(): void =>
															chooseCourse(c)
														}
													>
														<CourseSummary
															course={c}
														/>
													</button>
												</li>
											),
										)}
									</ul>
								) : (
									<p className="p-3">No matching courses.</p>
								)}
							</div>
						)}
					</div>
					{course && <CourseSummary course={course} />}
				</div>
				<div className="grid gap-3">
					<Label>
						<Checkbox
							checked={droppable}
							onChange={(event): void =>
								setDroppable(event.currentTarget.checked)
							}
						/>
						Student may drop
					</Label>
					<Label>
						<Checkbox
							checked={budgeted}
							onChange={(event): void =>
								setBudgeted(event.currentTarget.checked)
							}
						/>
						Counts toward their budget
					</Label>
					<Button
						type="submit"
						size="default"
						className="min-h-12 w-full bg-teal-700 text-base font-semibold text-white hover:bg-teal-800"
						disabled={!canPlace}
					>
						{placeLabel(selectedIDs.length)}
					</Button>
				</div>
			</div>
		</form>
	)
}
