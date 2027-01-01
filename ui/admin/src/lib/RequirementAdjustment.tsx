// The part of the student editor that says a student is held to
// something other than their grade's requirements.
import type { AdminStudent } from "@common/adminApi"
import { Button } from "@common/components/ui/button"
import { Checkbox, Label, Textarea } from "@common/components/ui/input"
import type { RequirementStatus } from "@common/types"
import type { ReactElement } from "react"

export interface Adjustment {
	adjusted: boolean
	notes: string
}

export function adjustmentOf(student: AdminStudent): Adjustment {
	return {
		adjusted: student.requirements_adjusted,
		notes: student.requirement_notes,
	}
}

export function RequirementAdjustment({
	saved,
	value,
	onChange,
	status,
	busy,
	onmanualok,
}: {
	saved: Adjustment
	value: Adjustment
	onChange: (value: Adjustment) => void
	status: RequirementStatus
	busy: boolean
	onmanualok: () => void
}): ReactElement {
	return (
		<fieldset className="flex flex-col gap-3 rounded-md border p-3">
			<legend className="px-1 text-sm font-medium">
				Requirements adjustment
			</legend>
			<Label className="font-normal">
				<Checkbox
					checked={value.adjusted}
					onChange={(event): void => {
						onChange({
							...value,
							adjusted: event.currentTarget.checked,
						})
					}}
				/>
				This student’s requirements are adjusted
			</Label>
			{value.adjusted && (
				<>
					<Label className="flex-col items-start">
						Notes
						<Textarea
							rows={3}
							value={value.notes}
							placeholder="What is required of them, and why"
							onChange={(event): void => {
								onChange({
									...value,
									notes: event.currentTarget.value,
								})
							}}
						/>
					</Label>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="max-w-xs text-xs text-muted-foreground">
							Students never see the notes. A manual OK turns to
							Verify if the student changes their activities.
						</p>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={busy || status === "Manual OK"}
							onClick={onmanualok}
						>
							Mark as manual OK
						</Button>
					</div>
				</>
			)}
			{saved.adjusted && !value.adjusted && (
				<p role="status" className="text-sm text-destructive">
					Saving deletes the notes and any manual OK.
				</p>
			)}
		</fieldset>
	)
}
