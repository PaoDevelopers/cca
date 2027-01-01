// The support teachers in the course editor: a row each, in the order
// they are listed to students.
import { Button } from "@common/components/ui/button"
import { Input } from "@common/components/ui/input"
import type { SupportTeacher } from "@common/types"
import type { ReactElement } from "react"
import { TrashIcon } from "./icons"

export function SupportTeachersField({
	value,
	onChange,
}: {
	value: SupportTeacher[]
	onChange: (value: SupportTeacher[]) => void
}): ReactElement {
	const edit = (index: number, change: Partial<SupportTeacher>): void => {
		onChange(
			value.map((teacher, i): SupportTeacher =>
				i === index ? { ...teacher, ...change } : teacher,
			),
		)
	}

	return (
		<fieldset className="flex flex-col gap-2 rounded-md border p-3">
			<legend className="px-1 text-sm font-medium">
				Support teachers
			</legend>
			{value.map((teacher, index) => (
				<div key={index} className="flex items-center gap-2">
					<Input
						type="text"
						placeholder="Name"
						aria-label={`Support teacher ${String(index + 1)} name`}
						value={teacher.name}
						onChange={(event): void => {
							edit(index, { name: event.currentTarget.value })
						}}
					/>
					<Input
						type="email"
						placeholder="E-mail"
						aria-label={`Support teacher ${String(index + 1)} e-mail`}
						value={teacher.email}
						onChange={(event): void => {
							edit(index, { email: event.currentTarget.value })
						}}
						required
					/>
					<Button
						type="button"
						variant="outline"
						size="icon"
						className="shrink-0 text-muted-foreground hover:bg-destructive/10! hover:text-destructive"
						aria-label={`Remove support teacher ${String(index + 1)}`}
						tooltip="Remove this support teacher"
						onClick={(): void => {
							onChange(value.filter((_, i) => i !== index))
						}}
					>
						<TrashIcon />
					</Button>
				</div>
			))}
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="self-start"
				onClick={(): void => {
					onChange([...value, { name: "", email: "" }])
				}}
			>
				Add support teacher
			</Button>
		</fieldset>
	)
}
