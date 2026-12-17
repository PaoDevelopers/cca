import { Badge } from "@common/components/ui/badge"
import type { ReactElement } from "react"

// Important, because Badge sets a text colour of its own.
const colours = [
	"bg-teal-100 text-teal-900! dark:bg-teal-400/15 dark:text-teal-300!",
	"bg-indigo-100 text-indigo-900! dark:bg-indigo-400/15 dark:text-indigo-300!",
	"bg-amber-100 text-amber-900! dark:bg-amber-400/15 dark:text-amber-300!",
	"bg-rose-100 text-rose-900! dark:bg-rose-400/15 dark:text-rose-300!",
	"bg-sky-100 text-sky-900! dark:bg-sky-400/15 dark:text-sky-300!",
	"bg-purple-100 text-purple-900! dark:bg-purple-400/15 dark:text-purple-300!",
	"bg-lime-100 text-lime-900! dark:bg-lime-400/15 dark:text-lime-300!",
	"bg-orange-100 text-orange-900! dark:bg-orange-400/15 dark:text-orange-300!",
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
