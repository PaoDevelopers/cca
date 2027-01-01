// A teacher, as a link that writes to them where there is an address to
// write to.
import type { ReactElement } from "react"

export function TeacherName({
	name,
	email,
}: {
	name: string
	email: string
}): ReactElement {
	if (email === "") {
		return <>{name}</>
	}
	return (
		<a className="underline underline-offset-2" href={`mailto:${email}`}>
			{name === "" ? email : name}
		</a>
	)
}
