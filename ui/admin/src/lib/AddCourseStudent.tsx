import { placeEnrollments } from "@common/adminApi"
import { Button } from "@common/components/ui/button"
import { Dialog, DialogFooter, DialogHeader, DialogTitle } from "@common/components/ui/dialog"
import { Input, Label } from "@common/components/ui/input"
import { toast } from "@common/components/ui/toast"
import type { Course } from "@common/types"
import { useRef, useState, type ReactElement } from "react"
import { useAdminData } from "./data"

export function AddCourseStudent({
	course,
	onClose,
}: {
	course: Course
	onClose: () => void
}): ReactElement {
	const data = useAdminData()
	const input = useRef<HTMLInputElement>(null)
	const [query, setQuery] = useState("")
	const [selectedID, setSelectedID] = useState("")
	const [message, setMessage] = useState("")
	const ready = data.ready("students", "enrollments")
	const words = query.trim().toLowerCase().split(/\s+/)
	const matches = query.trim() === "" ? [] : data.students.filter((student) => {
		const searchable = (student.name + " " + student.id).toLowerCase()
		return words.every((word) => searchable.includes(word))
	})
	const roster = data.enrollments.filter((e) => e.course_id === course.id)
	const enrolled = new Set(roster.map((e) => e.student_id))
	const selected = matches.find((student) => student.id === selectedID && !enrolled.has(student.id))

	async function add(another: boolean): Promise<void> {
		if (!selected || !ready || data.busy) return
		const dialog = input.current?.closest("dialog")
		// Use the same placement defaults as the Enrollments page.
		const ok = await data.runAccepting(
			(accept) => placeEnrollments(course.id, [selected.id], true, true, accept),
			"enrollments", "courses",
		)
		if (!ok) return
		const confirmation = selected.name + " added to " + course.name + "."
		if (another && dialog?.open) {
			setSelectedID("")
			setQuery("")
			setMessage(confirmation)
			input.current?.focus()
		} else {
			toast(confirmation)
			dialog?.close()
		}
	}

	return (
		<Dialog aria-labelledby="add-student-title" onClose={onClose}>
			<DialogHeader>
				<DialogTitle id="add-student-title">Add student to {course.name}</DialogTitle>
				<p className="text-sm text-muted-foreground">{course.id}</p>
			</DialogHeader>
			{data.ready("enrollments") && (
				<details className="mb-4 rounded-md border p-3">
					<summary className="cursor-pointer font-medium">Enrolled students ({roster.length})</summary>
					{roster.length === 0 ? <p>No students enrolled yet.</p> : (
						<ul className="mt-2 max-h-48 overflow-auto text-sm">
							{roster.map((e) => <li key={e.student_id} className="border-t py-1">{e.student_name} · {e.student_id} · {e.grade_id}</li>)}
						</ul>
					)}
				</details>
			)}
			<Label htmlFor="course-student-search">First name, surname or student number</Label>
			<Input id="course-student-search" type="search" ref={input} className="my-2"
				value={query} onChange={(event) => {
					setQuery(event.currentTarget.value)
					setSelectedID("")
					setMessage("")
				}} />
			{data.error && <p role="alert">{data.error}</p>}
			{!ready ? <p role="status">Loading students and enrolments…</p> :
				query.trim() !== "" && (matches.length === 0 ? <p role="status">No matching students.</p> :
					<fieldset className="max-h-64 overflow-y-auto">
						<legend className="sr-only">Matching students</legend>
						{matches.map((student) => (
							<label key={student.id} className="flex items-center gap-3 border-b p-2 text-sm">
								<input type="radio" name="course-student" checked={selectedID === student.id}
									disabled={enrolled.has(student.id)} onChange={() => setSelectedID(student.id)} />
								<span><strong>{student.name}</strong><br />{student.id} · {student.grade_id}</span>
								{enrolled.has(student.id) && <span className="ml-auto">Already enrolled</span>}
							</label>
						))}
					</fieldset>
				)}
			<p role="status" className="text-sm">{message}</p>
			<DialogFooter className="flex-wrap">
				<Button variant="outline" onClick={(event) => event.currentTarget.closest("dialog")?.close()}>Close</Button>
				<Button variant="outline" disabled={!ready || !selected || data.busy}
					onClick={() => void add(true)}>Add and add another</Button>
				<Button disabled={!ready || !selected || data.busy} onClick={() => void add(false)}>Add</Button>
			</DialogFooter>
		</Dialog>
	)
}
