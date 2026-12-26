// The Enrollments page's placement form, opened from a course's row
// with that course already chosen.
import { capacityLabel } from "@common/capacity"
import {
	Dialog,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@common/components/ui/dialog"
import type { Course } from "@common/types"
import { useId, type ReactElement } from "react"
import { useAdminData } from "./data"
import { EnrollmentForm } from "./EnrollmentForm"

export function AddCourseStudent({
	course,
	onClose,
}: {
	course: Course
	onClose: () => void
}): ReactElement {
	const data = useAdminData()
	const uid = useId()

	function runPlacing(
		action: (accept: string[], raiseCapacity: boolean) => Promise<void>,
	): Promise<boolean> {
		return data.runPlacing(action, "enrollments", "courses")
	}

	return (
		<Dialog aria-labelledby={`${uid}-title`} onClose={onClose}>
			<DialogHeader>
				<DialogTitle id={`${uid}-title`}>
					Add student to {course.name}
				</DialogTitle>
				<DialogDescription>
					{course.id} · {course.current_students}/
					{capacityLabel(course.max_students)} enrolled
				</DialogDescription>
			</DialogHeader>
			<EnrollmentForm
				students={data.students}
				enrollments={data.enrollments}
				studentsReady={data.ready("students", "enrollments")}
				courses={data.courses}
				course={course}
				busy={data.busy}
				runPlacing={runPlacing}
			/>
		</Dialog>
	)
}
