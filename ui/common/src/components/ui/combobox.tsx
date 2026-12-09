import * as React from "react"

import { Input } from "@common/components/ui/input"

interface ComboboxOption {
	value: string
	label: string
	hints?: string[]
	disabled?: boolean
}

// A text box with its own suggestion list, because the browser draws a
// <datalist> itself: it cannot be capped, placed or styled, and with
// hundreds of options it runs the height of the screen.
function Combobox({
	options,
	value,
	onValueChange,
	onPick,
	onEnter,
	className,
	...props
}: Pick<
	React.ComponentProps<"input">,
	"id" | "placeholder" | "aria-describedby" | "required" | "ref"
> & {
	options: ComboboxOption[]
	value: string
	onValueChange: (value: string) => void
	onPick: (option: ComboboxOption) => void
	onEnter?: () => void
	className?: string
}) {
	const uid = React.useId().replaceAll(":", "")
	const list = React.useRef<HTMLDivElement>(null)
	const [open, setOpen] = React.useState(false)
	// Kept by value, not position: a refreshed option list can shift
	// positions under the highlight and Enter would pick a neighbour.
	const [activeValue, setActiveValue] = React.useState<string | null>(null)

	const matches = React.useMemo(() => {
		const words = value.toLowerCase().split(/\s+/).filter(Boolean)
		return options.filter((option) => {
			const text =
				`${option.label} ${option.value} ${(option.hints ?? []).join(" ")}`.toLowerCase()
			return words.every((word) => text.includes(word))
		})
	}, [options, value])
	const active = matches.findIndex((option) => option.value === activeValue)
	const current = open ? matches[active] : undefined

	React.useEffect(() => {
		const el = list.current
		if (el === null || open === el.matches(":popover-open")) return
		if (open) el.showPopover()
		else el.hidePopover()
	}, [open])

	React.useEffect(() => {
		list.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest" })
	}, [active])

	function close() {
		setOpen(false)
		setActiveValue(null)
	}

	function pick(option: ComboboxOption) {
		if (option.disabled) return
		close()
		onPick(option)
	}

	function move(step: 1 | -1) {
		setOpen(true)
		const count = matches.length
		const start = active === -1 && step === -1 ? count : active
		for (let i = 1; i <= count; i++) {
			const next = (((start + step * i) % count) + count) % count
			const option = matches[next]
			if (option && !option.disabled) {
				setActiveValue(option.value)
				return
			}
		}
	}

	return (
		<>
			<Input
				type="text"
				role="combobox"
				autoComplete="off"
				aria-autocomplete="list"
				aria-expanded={open}
				aria-controls={`${uid}-list`}
				aria-activedescendant={
					current ? `${uid}-option-${String(active)}` : undefined
				}
				value={value}
				className={className}
				style={{ anchorName: `--${uid}-list` }}
				// Not on focus: a dialog focuses this box as it opens, and
				// the list would cover the dialog's buttons.
				onClick={() => {
					setOpen(true)
				}}
				onBlur={close}
				onChange={(event) => {
					onValueChange(event.currentTarget.value)
					setOpen(true)
					setActiveValue(null)
				}}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault()
						move(event.key === "ArrowDown" ? 1 : -1)
					} else if (event.key === "Escape" && open) {
						// Only the list closes, not a dialog around it.
						event.preventDefault()
						close()
					} else if (event.key === "Enter" && current) {
						event.preventDefault()
						pick(current)
					} else if (event.key === "Enter" && onEnter) {
						event.preventDefault()
						close()
						onEnter()
					}
				}}
				{...props}
			/>
			<div
				ref={list}
				id={`${uid}-list`}
				role="listbox"
				popover="manual"
				data-slot="combobox-list"
				style={{ positionAnchor: `--${uid}-list` }}
				className="anchored-list overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
				onMouseDown={(event) => {
					event.preventDefault()
				}}
			>
				{matches.length === 0 ? (
					<div className="py-6 text-center text-sm">No results.</div>
				) : (
					matches.map((option, index) => (
						<div
							key={option.value}
							id={`${uid}-option-${String(index)}`}
							role="option"
							aria-selected={index === active}
							aria-disabled={option.disabled}
							className="flex cursor-default items-center gap-4 rounded-sm px-2 py-1.5 text-sm aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-selected:bg-accent aria-selected:text-accent-foreground"
							onMouseMove={() => {
								if (index !== active)
									setActiveValue(option.value)
							}}
							onClick={() => {
								pick(option)
							}}
						>
							<span className="truncate">{option.label}</span>
							{option.hints?.map((hint) => (
								<span
									key={hint}
									className="shrink-0 text-muted-foreground"
								>
									{hint}
								</span>
							))}
						</div>
					))
				)}
			</div>
		</>
	)
}

export { Combobox, type ComboboxOption }
