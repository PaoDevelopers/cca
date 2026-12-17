import { Badge } from "@common/components/ui/badge"
import type { ReactElement } from "react"

const colours = [
	"bg-teal-100 text-teal-900",
	"bg-indigo-100 text-indigo-900",
	"bg-amber-100 text-amber-900",
	"bg-rose-100 text-rose-900",
	"bg-sky-100 text-sky-900",
	"bg-purple-100 text-purple-900",
	"bg-lime-100 text-lime-900",
	"bg-orange-100 text-orange-900",
]

// Use the full category list so filtering or sorting courses never changes a colour.
export function categoryColours(
	categories: ReadonlyArray<{ id: string }>,
): Map<string, string> {
	return new Map(
		categories
			.map((c) => c.id)
			.sort()
			.map((id, index) => [id, colours[index % colours.length] ?? ""]),
	)
}

export function CategoryBadge({
	id,
	coloursByID,
}: {
	id: string
	coloursByID: Map<string, string>
}): ReactElement {
	return (
		<Badge variant="outline" className={coloursByID.get(id)}>
			{id}
		</Badge>
	)
}
