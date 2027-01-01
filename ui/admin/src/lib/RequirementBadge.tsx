// Where a student stands on their requirements. Verify is the loudest
// of the four: it is the one that asks staff to do something.
import { Badge } from "@common/components/ui/badge"
import type { RequirementStatus } from "@common/types"
import type { ReactElement } from "react"

const variants = {
	OK: "secondary",
	Unsatisfied: "destructive",
	"Manual OK": "outline",
	Verify: "solidDestructive",
} as const

export function RequirementBadge({
	status,
}: {
	status: RequirementStatus
}): ReactElement {
	return <Badge variant={variants[status]}>{status}</Badge>
}
