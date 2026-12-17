import { NativeSelect } from "@common/components/ui/input"
import type { ReactElement } from "react"

export function RequirementsFilter({
	value,
	onChange,
}: {
	value: string
	onChange: (value: string) => void
}): ReactElement {
	return (
		<label className="flex items-center gap-2 text-sm">
			Requirements
			<NativeSelect
				value={value}
				onChange={(event) => onChange(event.currentTarget.value)}
			>
				<option value="">All</option>
				<option>Unsatisfied</option>
				<option>OK</option>
			</NativeSelect>
		</label>
	)
}
