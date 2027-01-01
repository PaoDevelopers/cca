// The admin app against the real server. Kept to the things that only
// a browser can answer: that the route's ?q= reaches the filter box,
// that a write goes through the API and is reflected, and that the two
// apps agree about whether a student has met their requirements.

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { after, afterEach, before, describe, it } from "node:test"
import type { Page } from "playwright-core"
import { startHarness, subjects, type Harness } from "./harness.js"

// The import's columns, in order. Kept beside the tests that build
// files rather than imported from the Go source it mirrors: if the two
// drift, the header check rejects the file and these fail loudly.
const courseImportColumns = [
	"id",
	"name",
	"description",
	"periods",
	"max_students",
	"invite_only",
	"teacher",
	"teacher_email",
	"location",
	"term",
	"cost",
	"category",
	"allowed_legal_sexes",
	"allowed_grades",
	"support_teachers",
]

// How long the tab opened by "Sign in as" has to show the student's
// own page. Generous: it is a fresh page load against the real server,
// and this is a backstop, not a performance budget.
const studentTabTimeout = 10_000

interface SeededStudent {
	id: string
}

interface SeededGrade {
	id: string
	is_open: boolean
	max_budgeted_periods: number | null
	min_distinct_categories: number
}

interface SeededCategory {
	id: string
	name: string
}

interface SeededCourse {
	id: string
	// null for a course with no cap; see internal/db/schemas/0007.
	max_students: number | null
}

// Waits for a copy to land. Polled from here because waitForFunction
// takes the promise an async predicate returns as true, whatever it
// resolves to, and reading the clipboard is async.
async function clipboardHolds(page: Page, expected: string): Promise<void> {
	const read = (): Promise<string> =>
		page.evaluate((): Promise<string> => navigator.clipboard.readText())
	for (let i = 0; i < 50 && (await read()) !== expected; i++) {
		await page.waitForTimeout(100)
	}
	assert.equal(await read(), expected)
}

describe("admin", (): void => {
	let harness: Harness | null = null

	before(async (): Promise<void> => {
		harness = await startHarness()
	})

	after(async (): Promise<void> => {
		await harness?.close()
	})
	afterEach(async (): Promise<void> => {
		await harness?.closeContexts()
	})

	async function adminPage(hash: string): Promise<Page> {
		assert.ok(harness !== null)
		const context = await harness.contextFor("admin", subjects.admin)
		const page = await context.newPage()
		await page.goto(`/admin/${hash}`)
		return page
	}

	it("summarises the data on the home page", async (): Promise<void> => {
		const page = await adminPage("#/")
		const students = page
			.locator("main")
			.getByRole("link", { name: /^Students/ })
		await students.waitFor()
		assert.match(await students.innerText(), /^Students\s+2\b/)
		await page.getByText("Requirements met, by grade").waitFor()
	})

	it("combines the requirements selector with the student search", async (): Promise<void> => {
		const page = await adminPage("#/students")
		const selector = page.getByRole("combobox", { name: "Requirements" })
		await selector.selectOption({ label: "Unsatisfied" })
		await page.getByText("No students match your filter.").waitFor()
		await page.locator("input[type=search]").fill("Alice")
		await selector.selectOption({ label: "OK" })
		await page.getByText("1 of 2 students shown").waitFor()
		await page.getByText("Alice Example").waitFor()
	})

	// The home page's link puts the term in the filter box, and the
	// selector beside it has to say what the list is narrowed to.
	it("lists the students the home page counts as short", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		stack.exec(
			"UPDATE grades SET min_distinct_categories = 1 WHERE id = 'Y9'",
		)

		try {
			const page = await adminPage("#/")
			await page.request.post("/admin/api/enrollments", {
				data: {
					course_id: "CH",
					student_ids: [subjects.alice],
					policy: "Admin added",
					accept: [],
				},
			})
			await page.reload()
			await page.getByRole("link", { name: /1 of 2 still short/ }).click()

			const selector = page.getByRole("combobox", {
				name: "Requirements",
			})
			const rows = page.locator("tbody tr")
			await page.getByText("1 of 2 students shown").waitFor()
			assert.match(await rows.innerText(), /Bob Example[^]*Unsatisfied/)
			assert.equal(await selector.inputValue(), "Unsatisfied")

			// The selector takes the term over rather than adding to it.
			await selector.selectOption({ label: "OK" })
			await page.getByText("Alice Example").waitFor()
			assert.equal(await rows.count(), 1)
			const box = page.locator("input[type=search]")
			assert.equal(await box.inputValue(), "grade:Y9")

			await selector.selectOption({ label: "Unsatisfied" })
			await page.getByText("Bob Example").waitFor()
			assert.equal(await rows.count(), 1)

			await selector.selectOption({ label: "All" })
			await page.getByText("2 students", { exact: true }).waitFor()
		} finally {
			stack.exec(`
				DELETE FROM enrollments WHERE student_id = '${subjects.alice}';
				UPDATE grades SET min_distinct_categories = 0 WHERE id = 'Y9';
			`)
		}
	})

	// One story, because each step is the state the next begins from:
	// staff adjust a student, the student is told that and not why, and
	// the student changing their activities asks staff to look again.
	it("adjusts a student's requirements and asks again when they change activities", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		stack.exec(
			"UPDATE grades SET min_distinct_categories = 1 WHERE id = 'Y9'",
		)

		try {
			const page = await adminPage("#/students")
			const row = page.locator("tbody tr", { hasText: "Bob Example" })
			await row.getByText("Unsatisfied").waitFor()

			await page.getByRole("button", { name: "Edit s1002" }).click()
			const editor = page.getByRole("dialog")
			await editor.getByLabel(/requirements are adjusted/).check()
			await editor.getByLabel("Notes").fill("One activity: knee injury.")
			await editor
				.getByRole("button", { name: "Save s1002", exact: true })
				.click()
			await row.getByText("Verify").waitFor()

			await page.getByRole("button", { name: "Edit s1002" }).click()
			assert.equal(
				await editor.getByLabel("Notes").inputValue(),
				"One activity: knee injury.",
			)
			await editor
				.getByRole("button", { name: "Mark as manual OK" })
				.click()
			await editor.getByText("Requirements Manual OK").waitFor()
			await editor
				.getByRole("button", { name: "Cancel editing s1002" })
				.click()

			// Counted apart from both the met and the short.
			const selector = page.getByRole("combobox", {
				name: "Requirements",
			})
			for (const [status, shown] of [
				["Manual OK", "1 of 2"],
				["Unsatisfied", "1 of 2"],
				["OK", "0 of 2"],
			] as const) {
				await selector.selectOption({ label: status })
				await page.getByText(`${shown} students shown`).waitFor()
			}
			await selector.selectOption({ label: "All" })

			const student = await stack.contextFor("student", subjects.bob)
			const own = await student.newPage()
			const bodies: string[] = []
			own.on("response", (response): void => {
				if (response.url().includes("/student/api/")) {
					void response.text().then(
						(text): void => {
							bodies.push(text)
						},
						(): void => undefined,
					)
				}
			})
			await own.goto("/student/")
			await own
				.getByText("CCA staff have adjusted your requirements.")
				.first()
				.waitFor()
			assert.equal(await own.getByText(/not satisfied your/).count(), 0)

			// The student's own change, through their own API.
			const response = await own.request.put(
				"/student/api/my_enrollments",
				{ data: { course_id: "CH" } },
			)
			assert.ok(response.ok(), await response.text())
			await row.getByText("Verify").waitFor()
			assert.ok(bodies.length > 0)
			assert.ok(!bodies.join("\n").includes("knee"))

			await page.goto("/admin/#/")
			await page.getByRole("link", { name: "1 to verify" }).click()
			await page.getByText("1 of 2 students shown").waitFor()
			assert.equal(await selector.inputValue(), "Verify")

			// Clearing the tick says what goes with it.
			await page.getByRole("button", { name: "Edit s1002" }).click()
			await editor.getByLabel(/requirements are adjusted/).uncheck()
			await editor.getByText(/deletes the notes/).waitFor()
			await editor
				.getByRole("button", { name: "Save s1002", exact: true })
				.click()
			await page.getByText("0 of 2 students shown").waitFor()
		} finally {
			stack.exec(`
				DELETE FROM student_requirement_adjustments;
				DELETE FROM enrollments WHERE student_id = '${subjects.bob}';
				UPDATE grades SET min_distinct_categories = 0 WHERE id = 'Y9';
			`)
		}
	})

	it("lists the seeded students", async (): Promise<void> => {
		const page = await adminPage("#/students")
		await page.getByText("Alice Example").waitFor()

		const table = await page.locator("table").first().innerText()
		assert.match(table, /s1001/)
		assert.match(table, /Bob Example/)
	})

	// The addresses are assembled in the browser from ids the API
	// sends — there is no email column anywhere for a Go test to
	// check — and what makes them useful is the exact separator
	// Outlook wants. So the clipboard itself is read.
	it("copies the listed students' addresses for a mail client", async (): Promise<void> => {
		assert.ok(harness !== null)
		const context = await harness.contextFor("admin", subjects.admin)
		await context.grantPermissions(["clipboard-read", "clipboard-write"])

		const page = await context.newPage()
		await page.goto("/admin/#/students")
		await page.getByText("Alice Example").waitFor()

		// The copy is a button in the Data tools panel, which stays
		// open once expanded.
		await page.getByText("Data tools", { exact: true }).click()
		const copy = page.getByRole("button", {
			name: "Copy students’ email addresses",
		})
		const clipboard = (): Promise<string> =>
			page.evaluate((): Promise<string> => navigator.clipboard.readText())

		await copy.click()
		await page.getByText("Copied 2.").waitFor()
		assert.equal(
			await clipboard(),
			`${subjects.alice}@stu.ykpaoschool.cn; ${subjects.bob}@stu.ykpaoschool.cn`,
		)

		await page.getByLabel("Select all filtered students").check()
		await page.getByLabel("Select s1002").uncheck()
		await page
			.getByRole("button", { name: "Copy selected student emails" })
			.click()
		await page.getByText("Copied 1.").waitFor()
		assert.equal(await clipboard(), `${subjects.alice}@stu.ykpaoschool.cn`)
		await page.getByRole("button", { name: "Clear selection" }).click()

		// The listed students, not every student: an administrator who
		// has narrowed the table means the people in it.
		await page.locator("input[type=search]").fill(`id:${subjects.bob}`)
		await page.getByText("1 of 2 students shown").waitFor()
		await copy.click()
		// Not the toast: the previous copy's "Copied 1." may still show.
		await clipboardHolds(page, `${subjects.bob}@stu.ykpaoschool.cn`)

		// Nothing listed is nothing to copy, rather than an empty
		// clipboard silently replacing what was in it.
		await page.locator("input[type=search]").fill("id:nobody")
		await page.getByText("0 of 2 students shown").waitFor()
		assert.equal(await copy.isDisabled(), true)
		await page.goto("/admin/#/courses")
		await page.getByLabel("Select all filtered courses").check()
		await page.getByText("2 without lead email").waitFor()
		await page.getByRole("button", { name: "Copy teacher emails" }).click()
		await clipboardHolds(page, "mel@example.org")
	})

	// Signing in as a student, which is three things at once and only
	// a browser can see all three: the endpoint mints a session, the
	// browser stores it in the *student* cookie, and the tab that
	// asked keeps its administrator session. The Go tests can check
	// the Set-Cookie header; they cannot check that the second tab
	// then loads that student's own page, or that the first tab still
	// belongs to an administrator afterwards.
	it("signs an administrator in as a student in a second tab", async (): Promise<void> => {
		const page = await adminPage("#/students")
		await page.getByText("Bob Example").waitFor()

		const context = page.context()
		const adminCookieBefore = (await context.cookies()).find(
			(c): boolean => c.name === "admin_session",
		)
		assert.ok(adminCookieBefore !== undefined)

		// The tab is opened by the click itself; anything else is a
		// pop-up as far as the browser is concerned, and this is the
		// only test that would notice it being blocked.
		// What both tabs said, for a failure that happens only elsewhere.
		const seen: string[] = []
		context.on("response", (r): void => {
			seen.push(
				`${String(r.status())} ${r.request().method()} ${r.url()}`,
			)
		})
		context.on("console", (m): void => {
			if (m.type() === "error") seen.push(`console: ${m.text()}`)
		})
		context.on("close", (): void => {
			seen.push("context closed")
		})
		const opened = context.waitForEvent("page")
		await page
			.getByRole("button", { name: `Sign in as ${subjects.bob}` })
			.click()
		const student = await opened
		student.on("pageerror", (e): void => {
			seen.push(`pageerror: ${e.message}`)
		})
		student.on("close", (): void => {
			seen.push("student tab closed")
		})

		// Bob's page, from Bob's own session: the header is served
		// from /student/api/user_info, which reads the cookie.
		//
		// Bounded, unlike most waits in this file: a session that was
		// never minted leaves the second tab on the sign-in page, and
		// an unbounded wait there does not fail this test — it stalls
		// until the whole file times out, taking every later test with
		// it.
		try {
			await student
				.getByText("Bob Example")
				.waitFor({ timeout: studentTabTimeout })
		} catch (err) {
			const text = await student
				.locator("body")
				.innerText()
				.catch((): string => "(unreadable)")
			const admin = await page
				.locator("body")
				.innerText()
				.catch((): string => "(unreadable)")
			throw new Error(
				`${String(err)}\nurl: ${student.url()}\nseen: ${seen.join(" | ")}\nbody: ${text.slice(0, 400)}\nadmin: ${admin.slice(0, 300)}`,
			)
		}
		assert.match(student.url(), /\/student\/$/)
		const banner = await student.getByRole("banner").innerText()
		assert.match(banner, new RegExp(subjects.bob))

		const cookies = await context.cookies()
		const studentCookie = cookies.find(
			(c): boolean => c.name === "student_session",
		)
		assert.ok(
			studentCookie !== undefined,
			"no student session was stored in the browser",
		)

		// The administrator's own session is untouched, so the tab
		// they started from is still an administrator's. Both halves
		// matter: an unchanged cookie, and an admin area that still
		// serves the app rather than a sign-in page.
		const adminCookieAfter = cookies.find(
			(c): boolean => c.name === "admin_session",
		)
		assert.equal(adminCookieAfter?.value, adminCookieBefore.value)
		await page.reload()
		await page.getByText("Bob Example").waitFor()

		// And a second student replaces the first, rather than the
		// browser keeping whoever was signed in first.
		const reopened = context.waitForEvent("page")
		await page
			.getByRole("button", { name: `Sign in as ${subjects.alice}` })
			.click()
		const other = await reopened
		await other
			.getByText("Alice Example")
			.waitFor({ timeout: studentTabTimeout })
		assert.match(
			await other.getByRole("banner").innerText(),
			new RegExp(subjects.alice),
		)
	})

	// The filter box is bound to the route rather than copied into local
	// state, so a link carrying ?q= must arrive filtered.
	it("seeds the filter box from the route", async (): Promise<void> => {
		const page = await adminPage(
			`#/students?q=${encodeURIComponent("grade:Y9")}`,
		)
		await page.getByText("Alice Example").waitFor()

		const box = page.locator('input[type="search"]').first()
		assert.equal(await box.inputValue(), "grade:Y9")
	})

	it("sorts courses by lead teacher and location", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		const sorted = async (
			column: string,
			direction: string,
		): Promise<string> => {
			await page.getByRole("button", { name: column }).click()
			await page
				.locator(`th[aria-sort=${direction}]`, { hasText: column })
				.waitFor()
			const names = await page
				.getByRole("cell", { name: /^(Basketball|Baking|Chess)$/ })
				.allInnerTexts()
			return names.join()
		}

		// Kim, Mel, Ray; then Gym, Kitchen, S206.
		assert.equal(
			await sorted("Lead teacher", "ascending"),
			"Baking,Basketball,Chess",
		)
		assert.equal(
			await sorted("Lead teacher", "descending"),
			"Chess,Basketball,Baking",
		)
		assert.equal(
			await sorted("Location", "ascending"),
			"Basketball,Baking,Chess",
		)
		assert.equal(
			await sorted("Location", "descending"),
			"Chess,Baking,Basketball",
		)
	})

	it("remembers the chosen course columns across a reload", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		const location = page.getByRole("columnheader", { name: "Location" })
		await location.waitFor()

		await page.getByText("Choose columns", { exact: true }).click()
		await page.getByLabel("Location", { exact: true }).uncheck()
		await location.waitFor({ state: "detached" })

		await page.reload()
		await page.getByText("Basketball").waitFor()
		assert.equal(await location.count(), 0)
		assert.equal(
			await page
				.getByRole("columnheader", { name: "Lead teacher" })
				.count(),
			1,
		)

		await page.getByText("Choose columns", { exact: true }).click()
		await page.getByLabel("Location", { exact: true }).check()
		await location.waitFor()
	})

	it("keeps list management above the results and reports their count", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		const status = page.locator(".admin-list-status p").first()
		await status.waitFor()
		assert.equal(await status.innerText(), "3 courses")
		await page.getByRole("button", { name: "Clear the filter" }).waitFor()
		assert.equal(
			await page
				.getByRole("button", { name: "Clear the filter" })
				.isDisabled(),
			true,
		)

		const filter = page.getByLabel("Filter", { exact: true })
		await filter.fill("Basketball")
		await page.waitForFunction(
			(): boolean =>
				document
					.querySelector(".admin-list-status p")
					?.textContent.trim() === "1 of 3 courses shown",
		)

		const clear = page.getByRole("button", { name: "Clear the filter" })
		assert.equal(await clear.isDisabled(), false)
		await clear.click()
		await page.waitForFunction(
			(): boolean =>
				document
					.querySelector(".admin-list-status p")
					?.textContent.trim() === "3 courses",
		)

		// Creation and bulk data tools are reachable before entering the
		// scrollable table, but the large editor stays out of the way.
		const add = page.getByText("Add course", { exact: true })
		await add.waitFor()
		await page.getByText("Data tools", { exact: true }).waitFor()
		assert.equal(
			await page.locator("form.editor").first().isVisible(),
			false,
		)
		await add.click()
		assert.equal(
			await page.locator("form.editor").first().isVisible(),
			true,
		)
	})

	// Two edits committed in quick succession must both be sent and
	// both take effect. The writes are queued rather than skipped when
	// one is outstanding: returning early used to discard the second
	// silently, with no request, no message, and the control snapping
	// back to its old value.
	//
	// Number fields commit on blur, so the gesture that commits one is
	// the gesture that starts the next — which is exactly how these
	// forms are used, and exactly the window that used to lose a
	// write. Fields rather than buttons deliberately: buttons *are*
	// disabled while a write is outstanding, so that an action is not
	// repeated by accident, but a value the user has already changed
	// is an instruction and must not be dropped.
	it("does not drop a write committed while another is in flight", async (): Promise<void> => {
		const page = await adminPage("#/grades")
		await page.locator("article.card").first().waitFor()

		const writes: string[] = []
		page.on("request", (request): void => {
			if (
				request.url().includes("/admin/api/grades/") &&
				request.method() === "PUT"
			) {
				writes.push(request.url())
			}
		})

		const y9 = page.locator("article.card", { hasText: "Y9" })
		const y10 = page.locator("article.card", { hasText: "Y10" })

		// Typing commits nothing yet.
		await y9.locator('input[type="number"]').first().fill("3")

		// Focusing the other card's field blurs the one above, firing
		// the first write; this one is still uncommitted.
		await y10.locator('input[type="number"]').first().fill("2")

		// And this commits it, while the first is still outstanding.
		await page.locator("h1").click()

		await page.waitForTimeout(2000)

		assert.equal(writes.length, 2, "both writes should have been sent")

		// Both took effect, rather than the second being discarded.
		const response = await page.request.get("/admin/api/grades")
		const grades = (await response.json()) as SeededGrade[]
		const seededY9 = grades.find((g): boolean => g.id === "Y9")
		const seededY10 = grades.find((g): boolean => g.id === "Y10")
		assert.equal(seededY9?.max_budgeted_periods, 3)
		assert.equal(seededY10?.max_budgeted_periods, 2)
	})

	it("explains empty window bounds and groups category minimums as requirements", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		stack.exec(
			"UPDATE grades SET opens_at = NULL, closes_at = NULL WHERE id = 'Y9'",
		)

		try {
			const page = await adminPage("#/grades")
			const heading = page.getByRole("heading", {
				name: "Y9",
				exact: true,
			})
			await heading.waitFor()
			const card = page.locator("article.card", { has: heading })
			assert.match(
				await card.innerText(),
				/Closed; no opening or closing time is set\./,
			)

			const open = card.getByRole("button", { name: "Open now" })
			const close = card.getByRole("button", { name: "Close now" })
			assert.equal(await open.isDisabled(), false)
			assert.equal(await close.isDisabled(), true)

			const limits = card.getByRole("group", { name: "Limits" })
			const requirements = card.getByRole("group", {
				name: "Requirements",
			})
			assert.equal(
				await limits.getByLabel("Distinct categories for Y9").count(),
				0,
			)
			assert.equal(
				await requirements
					.getByLabel("Distinct categories for Y9")
					.count(),
				1,
			)

			await open.click()
			await card
				.getByText(/Open since .*; no automatic closing time\./)
				.waitFor()
			assert.equal(await open.isDisabled(), true)
			assert.equal(await close.isDisabled(), false)
		} finally {
			stack.exec(
				"UPDATE grades SET opens_at = now() - interval '1 hour', closes_at = NULL WHERE id = 'Y9'",
			)
		}
	})

	// A different port on the same host is a different *origin* but the
	// same *site*, so SameSite=Lax still attaches the admin session
	// cookie: this is the case Lax does not cover and
	// http.CrossOriginProtection does. Multipart is used deliberately —
	// it is a CORS-simple content type, so the browser really sends the
	// request instead of stopping at a preflight.
	//
	// CORS keeps the page from reading the response, so the assertion
	// is the one that matters anyway: the write must not have happened.
	it("refuses a cross-origin write that still carries the session", async (): Promise<void> => {
		assert.ok(harness !== null)

		const context = await harness.contextFor("admin", subjects.admin)
		const page = await context.newPage()
		await page.goto(`${harness.otherOrigin}/attacker.html`)

		const sent = await page.evaluate(
			async (target: string): Promise<string> => {
				const form = new FormData()
				form.set(
					"spreadsheet",
					new File(
						["id,name,grade,legal_sex\ns9001,Mallory,Y9,F\n"],
						"students.csv",
					),
				)
				try {
					await fetch(`${target}/admin/api/students/import`, {
						method: "POST",
						body: form,
						credentials: "include",
					})
					return "response readable"
				} catch {
					// Expected: no CORS headers on the refusal.
					return "blocked by CORS"
				}
			},
			harness.baseURL,
		)

		// Whatever the page could see, the server must not have acted.
		const response = await page.request.get(
			`${harness.baseURL}/admin/api/students`,
		)
		const students = (await response.json()) as SeededStudent[]
		assert.ok(
			!students.some((s): boolean => s.id === "s9001"),
			`the cross-origin import was applied (fetch outcome: ${sent})`,
		)
	})

	// The accept protocol, end to end: a write that would break a
	// negotiable rule comes back refused and carrying what it would
	// break, the dialog lists it, and confirming re-sends the codes.
	//
	// The socket cap, on the wire and in the browser.
	//
	// Two defects met here. The hub keyed every administrator under the
	// constant "ADMIN", so a cap meant as "how many sockets one person
	// may hold" was a cap of eight for the school; and an evicted page
	// reconnected three seconds later, evicting the next oldest, which
	// reconnected. Ten tabs of one administrator produced nineteen new
	// sockets and seventy-six full reloads in thirty idle seconds, for
	// as long as the tabs stayed open.
	//
	// Raw sockets rather than ten pages: what is under test is the
	// close code the server sends and the fact that the survivors are
	// untouched.
	it("evicts the oldest socket over the cap, and says so", async (): Promise<void> => {
		const page = await adminPage("#/courses")

		const codes = await page.evaluate(async (): Promise<number[]> => {
			// One more than the cap in internal/web/websocket.go.
			const wanted = 9
			const url = new URL("/admin/api/events", window.location.href)
			url.protocol = url.protocol === "http:" ? "ws:" : "wss:"

			const closed: number[] = []
			const sockets: WebSocket[] = []
			let cleaningUp = false

			try {
				// In order, so "oldest" means something.
				for (let i = 0; i < wanted; i++) {
					const socket = new WebSocket(url)
					sockets.push(socket)
					socket.addEventListener("close", (event): void => {
						if (!cleaningUp) {
							closed.push(event.code)
						}
					})
					await new Promise<void>((resolve, reject): void => {
						const removeListeners = (): void => {
							socket.removeEventListener("open", opened)
							socket.removeEventListener("error", errored)
							socket.removeEventListener("close", closedEarly)
							clearTimeout(timer)
						}
						const opened = (): void => {
							removeListeners()
							resolve()
						}
						const errored = (): void => {
							removeListeners()
							reject(
								new Error(
									`WebSocket ${String(i + 1)} failed to open`,
								),
							)
						}
						const closedEarly = (event: CloseEvent): void => {
							removeListeners()
							reject(
								new Error(
									`WebSocket ${String(i + 1)} closed before opening with code ${String(event.code)}`,
								),
							)
						}
						socket.addEventListener("open", opened)
						socket.addEventListener("error", errored)
						socket.addEventListener("close", closedEarly)
						const timer = setTimeout((): void => {
							removeListeners()
							reject(
								new Error(
									`WebSocket ${String(i + 1)} did not open within 5 seconds`,
								),
							)
						}, 5000)
					})
				}

				const deadline = Date.now() + 5000
				while (closed.length === 0 && Date.now() < deadline) {
					await new Promise<void>((resolve): void => {
						setTimeout(resolve, 25)
					})
				}
				if (closed.length === 0) {
					throw new Error("no WebSocket was evicted within 5 seconds")
				}

				return closed
			} finally {
				cleaningUp = true
				for (const socket of sockets) {
					socket.close()
				}
			}
		})

		// Exactly one closed on its own, and with the code that means
		// "do not retry this". The page's own socket is one of the
		// nine's elders, so the count is what the cap implies rather
		// than zero.
		assert.ok(
			codes.length >= 1,
			"nothing was evicted; the cap did not apply",
		)
		assert.ok(
			codes.every((code): boolean => code === 4001),
			`evicted sockets closed with ${JSON.stringify(codes)}, want 4001 so the client stops retrying`,
		)
	})

	// The example spreadsheets the import forms link to, imported.
	//
	// Not a check that they parse — a Go test does that, and it is the
	// weaker half. Three separate files have to agree with each other
	// as well as with the importers: the enrolment example names
	// students and courses from the other two, and those have to
	// satisfy the rules. They did not. The girls' floorball row was
	// given a male student, and nothing but a real import could have
	// said so.
	it("imports the example spreadsheets it hands out", async (): Promise<void> => {
		assert.ok(harness !== null)
		const page = await adminPage("#/courses")

		// The vocabulary the examples name. They are a shape, not a
		// fixture, so nothing ships these rows.
		harness.exec(`
			INSERT INTO categories (id, name) VALUES
				('TECH','Technology example'),('ART','Art example')
				ON CONFLICT DO NOTHING;
			INSERT INTO periods (id, name, sort_order) VALUES
				('MON1','Monday 1 example',90),('WED1','Wednesday 1 example',91),
				('TUE2','Tuesday 2 example',92),('THU2','Thursday 2 example',93),
				('FRI1','Friday 1 example',94)
				ON CONFLICT DO NOTHING;
			INSERT INTO grades (id, name, min_distinct_categories, sort_order) VALUES
				('Y10','Year 10 example',0,90),('Y11','Year 11 example',0,91)
				ON CONFLICT DO NOTHING;
		`)

		// In order: a course cannot name a category that is not there,
		// and an enrolment cannot name either of the other two.
		for (const section of ["students", "courses", "enrollments"]) {
			const file = `${section}_example.csv`
			const response = await page.request.post(
				`/admin/api/${section}/import`,
				{
					multipart: {
						spreadsheet: {
							name: file,
							mimeType: "text/csv",
							buffer: readFileSync(
								`../internal/web/static/${file}`,
							),
						},
					},
				},
			)

			assert.equal(
				response.status(),
				204,
				`${file} was rejected: ${await response.text()}`,
			)
		}

		// Put the fixture back: the other tests count what is here.
		harness.exec(`
			DELETE FROM enrollments WHERE course_id IN ('ROBOTICS','FLOORBALL','CHOIR');
			DELETE FROM courses WHERE id IN ('ROBOTICS','FLOORBALL','CHOIR');
			DELETE FROM students WHERE id LIKE 's225%';
			DELETE FROM grades WHERE name LIKE '% example';
			DELETE FROM periods WHERE name LIKE '% example';
			DELETE FROM categories WHERE name LIKE '% example';
		`)
	})

	// This is the path that replaced the override checkbox, and it is
	// the only place the YKV01 payload is decoded, displayed and
	// echoed back — so nothing below the browser can check it.
	it("refuses a breaking edit, then applies exactly what was confirmed", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		// Fill Basketball's two seats.
		await page.request.post("/admin/api/enrollments", {
			data: {
				course_id: "BB",
				student_ids: [subjects.alice, subjects.bob],
				policy: "Admin added",
				accept: [],
			},
		})

		await page.reload()
		await page.getByText("Basketball").waitFor()

		// Shrinking it below its enrollment breaks the capacity rule.
		const row = page.locator("tr", { hasText: "Basketball" })
		await row.getByRole("button", { name: /Edit BB/ }).click()

		// The edit sheet is its own dialog, named for the course.
		const editor = page
			.getByRole("dialog", { name: "Edit BB" })
			.locator("form.editor")
		await editor.getByLabel("Capacity").fill("1")
		await editor.getByRole("button", { name: "Save" }).click()

		// The refusal arrives as a dialog naming the violated fact in
		// the database's own words, not a generic failure. It opens over
		// the sheet, so it is picked out by its own name.
		const dialog = page.getByRole("dialog", { name: /would break/ })
		await dialog.waitFor()
		await dialog.getByText(/BB is over its new capacity \(2\/1\)/).waitFor()

		// Cancelling writes nothing.
		await dialog.getByRole("button", { name: "Cancel" }).click()

		// And the focus comes back to the button that started the
		// write, once the write has finished settling.
		//
		// It used to be lost twice over: disabling a focused button
		// moves the focus to <body> and re-enabling it does not bring
		// it back, and the dialog's buttons answered without calling
		// close(), so <dialog> never restored anything either. An
		// administrator working by keyboard was returned to the top of
		// the document after every write.
		await page.waitForFunction(
			(): boolean => document.activeElement?.tagName !== "BODY",
			undefined,
			{ timeout: 5000 },
		)
		const untouched = (await (
			await page.request.get("/admin/api/courses")
		).json()) as SeededCourse[]
		assert.equal(
			untouched.find((c): boolean => c.id === "BB")?.max_students,
			2,
			"a cancelled confirmation must not have written anything",
		)

		// Confirming re-sends with the codes accepted, and it applies.
		await editor.getByRole("button", { name: "Save" }).click()
		await dialog.waitFor()
		await dialog.getByRole("button", { name: "Continue anyway" }).click()

		await page.waitForFunction(
			(): boolean => document.activeElement?.tagName !== "BODY",
			undefined,
			{ timeout: 5000 },
		)

		await page.waitForTimeout(1000)
		const applied = (await (
			await page.request.get("/admin/api/courses")
		).json()) as SeededCourse[]
		assert.equal(
			applied.find((c): boolean => c.id === "BB")?.max_students,
			1,
			"the confirmed edit should have been applied",
		)

		// Put the fixture back.
		await page.request.delete("/admin/api/enrollments", {
			data: {
				course_id: "BB",
				student_ids: [subjects.alice, subjects.bob],
			},
		})
	})

	it("lists support teachers on a course for staff and students", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		try {
			// Basketball's lead has an address and Chess's has none.
			stack.exec(
				"INSERT INTO course_support_teachers VALUES ('BB', 1, '', 'zed@example.org')",
			)
			const page = await adminPage("#/courses")
			await page
				.context()
				.grantPermissions(["clipboard-read", "clipboard-write"])
			const row = page.locator("tbody tr", { hasText: "Chess" })
			await row.getByRole("button", { name: "Edit CH" }).click()

			const editor = page.getByRole("dialog")
			const add = editor.getByRole("button", {
				name: "Add support teacher",
			})
			await add.click()
			await add.click()
			await add.click()
			await editor.getByLabel("Support teacher 1 name").fill("Mistake")
			await editor.getByLabel("Support teacher 2 name").fill("Zhao, Ann")
			await editor
				.getByLabel("Support teacher 2 e-mail")
				.fill("ann@example.org")
			await editor
				.getByLabel("Support teacher 3 e-mail")
				.fill("office@example.org")
			await editor
				.getByRole("button", { name: "Remove support teacher 1" })
				.click()
			await editor.getByRole("button", { name: "Save" }).click()
			await row.getByText("Zhao, Ann; office@example.org").waitFor()

			await page.locator("input[type=search]").fill("support:ann")
			await page.getByText(/^1 of \d+ courses shown$/).waitFor()

			// Copying reaches them too, after the lead where the lead
			// can be reached at all.
			const copied = async (expected: string): Promise<void> => {
				await page
					.getByRole("button", { name: "Copy teacher emails" })
					.click()
				await clipboardHolds(page, expected)
			}
			await page.getByLabel("Select CH", { exact: true }).check()
			await page.getByText("1 without lead email").waitFor()
			await copied("ann@example.org; office@example.org")
			await page.getByLabel("Select CH", { exact: true }).uncheck()
			await page.locator("input[type=search]").fill("")
			await page.getByLabel("Select BB", { exact: true }).check()
			await copied("mel@example.org; zed@example.org")

			// The export, back in again, is the same list; and a file
			// from before the column existed leaves it alone.
			const exported = await (
				await page.request.get("/admin/api/courses/export")
			).text()
			assert.ok(
				exported.includes(
					'"Zhao, Ann <ann@example.org>; office@example.org"',
				),
				exported,
			)
			const older = [
				courseImportColumns.slice(0, -1).join(","),
				"CH,Chess,,TUE2,10,false,Ray,,S206,Year,,SPORT,,",
			].join("\n")
			const stored = async (): Promise<unknown> => {
				const courses = (await (
					await page.request.get("/admin/api/courses")
				).json()) as Array<Record<string, unknown>>
				return courses.find((c): boolean => c["id"] === "CH")
			}
			const original = await stored()
			for (const file of [exported, older]) {
				const response = await page.request.post(
					"/admin/api/courses/import",
					{
						multipart: {
							spreadsheet: {
								name: "courses.csv",
								mimeType: "text/csv",
								buffer: Buffer.from(file),
							},
						},
					},
				)
				assert.ok(response.ok(), await response.text())
				assert.deepEqual(await stored(), original)
			}

			const student = await stack.contextFor("student", subjects.alice)
			const own = await student.newPage()
			await own.goto("/student/")
			await own.getByRole("button", { name: /All courses/ }).click()
			const link = own.getByRole("link", { name: "Zhao, Ann" })
			await link.first().waitFor()
			assert.equal(
				await link.first().getAttribute("href"),
				"mailto:ann@example.org",
			)

			// Searching finds a course by who supports it, by name and
			// by address.
			const cards = own.locator("article.card")
			for (const typed of ["zhao", "office@example"]) {
				await own.getByPlaceholder("Search CCAs...").fill(typed)
				await own.getByText("Basketball").waitFor({ state: "detached" })
				assert.equal(await cards.count(), 1, typed)
				assert.match(await cards.innerText(), /Chess/)
				await own.getByPlaceholder("Search CCAs...").fill("")
				await own.getByText("Basketball").first().waitFor()
			}
		} finally {
			stack.exec("DELETE FROM course_support_teachers")
		}
	})

	// The course import is one call to upsert_courses, so a file with
	// several mistakes must come back naming all of them — that is the
	// whole reason it is not a loop — and a good file must be
	// re-loadable without becoming a fresh season.
	it("reports every bad row of a course import at once", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		const header = courseImportColumns.join(",")
		const good = "GOOD,Good course,,MON1,10,false,,,,Season,,SPORT,,,"

		const response = await page.request.post("/admin/api/courses/import", {
			multipart: {
				spreadsheet: {
					name: "courses.csv",
					mimeType: "text/csv",
					buffer: Buffer.from(
						[
							header,
							good,
							// Three distinct mistakes, on three
							// distinct rows.
							"lowercase,Bad id,,MON1,10,false,,,,Season,,SPORT,,,",
							"BAD2,Bad category,,MON1,10,false,,,,Season,,NOPE,,,",
							"BAD3,Bad capacity,,MON1,lots,false,,,,Season,,SPORT,,,",
							// Trailing newline, as a spreadsheet writes.
							"",
						].join("\n"),
					),
				},
			},
		})

		assert.equal(response.status(), 400, await response.text())

		const body = (await response.json()) as {
			error: {
				code: string
				malformed: Array<{ index: number; field: string }>
			}
		}
		assert.equal(body.error.code, "malformed")
		assert.deepEqual(
			body.error.malformed.map((m): number => m.index).sort(),
			[2, 3, 4],
			"every bad row should be reported, not just the first",
		)

		// And each names the column it was rejected on. Three
		// distinct mistakes that all read as "this value is wrong"
		// leave an administrator scanning fifteen columns by hand.
		assert.deepEqual(
			body.error.malformed
				.slice()
				.sort((a, b): number => a.index - b.index)
				.map((m): string => m.field),
			["id", "category", "max_students"],
		)

		// And nothing was written: the good row went with the bad ones.
		const survivors = (await (
			await page.request.get("/admin/api/courses")
		).json()) as SeededCourse[]
		assert.ok(
			!survivors.some((c): boolean => c.id === "GOOD"),
			"a refused import must leave nothing behind",
		)
	})

	it("imports a course file and can re-import it unchanged", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		const file = [
			courseImportColumns.join(","),
			"YOGA,Yoga,Calm,WED3,15,false,Sam,,Studio,Season,,SPORT,F,Y9,Ann <ann@example.org>; bo@example.org",
			"",
		].join("\n")

		const send = async (): Promise<number> => {
			const result = await page.request.post(
				"/admin/api/courses/import",
				{
					multipart: {
						spreadsheet: {
							name: "courses.csv",
							mimeType: "text/csv",
							buffer: Buffer.from(file),
						},
					},
				},
			)
			return result.status()
		}

		assert.equal(await send(), 204)

		// Again, byte for byte: an import that could only ever create
		// would make "the spreadsheet changed, load it again"
		// impossible.
		assert.equal(await send(), 204)

		const courses = (await (
			await page.request.get("/admin/api/courses")
		).json()) as Array<
			SeededCourse & {
				period_ids: string[]
				allowed_grade_ids: string[]
			}
		>
		const yoga = courses.filter((c): boolean => c.id === "YOGA")
		assert.equal(yoga.length, 1, "the re-import duplicated the course")

		const only = yoga[0]
		assert.ok(only !== undefined)
		assert.deepEqual(only.period_ids, ["WED3"])
		assert.deepEqual(only.allowed_grade_ids, ["Y9"])

		await page.request.delete("/admin/api/courses/YOGA")
	})

	it("refuses a course file that states one ID twice", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		// Applying these in order would leave "Second" standing and
		// report success, with nothing to say "First" was discarded.
		const file = [
			courseImportColumns.join(","),
			"DUP,First,,WED3,10,false,,,,Season,,SPORT,,,",
			"KEEP,Fine,,WED3,10,false,,,,Season,,SPORT,,,",
			"DUP,Second,,WED3,10,false,,,,Season,,SPORT,,,",
			"",
		].join("\n")

		const response = await page.request.post("/admin/api/courses/import", {
			multipart: {
				spreadsheet: {
					name: "courses.csv",
					mimeType: "text/csv",
					buffer: Buffer.from(file),
				},
			},
		})
		assert.equal(response.status(), 400, await response.text())

		const body = (await response.json()) as {
			error: {
				code: string
				malformed: Array<{ index: number; field: string }>
			}
		}
		assert.equal(body.error.code, "malformed")

		// Both colliding rows, not just the second: which to keep is
		// the administrator's decision.
		assert.deepEqual(
			body.error.malformed.map((m): number => m.index).sort(),
			[1, 3],
		)
		assert.deepEqual(
			body.error.malformed.map((m): string => m.field),
			["id", "id"],
		)

		// Nothing landed, including the row that was fine.
		const survivors = (await (
			await page.request.get("/admin/api/courses")
		).json()) as SeededCourse[]
		assert.ok(
			!survivors.some((c): boolean => c.id === "DUP" || c.id === "KEEP"),
			"a refused import must leave nothing behind",
		)
	})

	it("imports an uncapped course and exports it as unlimited", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		// The blank cell and the word both mean no cap, and a real 0
		// still means a cap that admits nobody.
		const file = [
			courseImportColumns.join(","),
			"OPEN1,Open one,,WED3,,false,,,,Season,,SPORT,,,",
			"OPEN2,Open two,,WED3,unlimited,false,,,,Season,,SPORT,,,",
			"SHUT,Shut,,WED3,0,false,,,,Season,,SPORT,,,",
			"",
		].join("\n")

		const sent = await page.request.post("/admin/api/courses/import", {
			multipart: {
				spreadsheet: {
					name: "courses.csv",
					mimeType: "text/csv",
					buffer: Buffer.from(file),
				},
			},
		})
		assert.equal(sent.status(), 204, await sent.text())

		const courses = (await (
			await page.request.get("/admin/api/courses")
		).json()) as SeededCourse[]
		const capOf = (id: string): number | null | undefined =>
			courses.find((c): boolean => c.id === id)?.max_students

		assert.equal(capOf("OPEN1"), null, "a blank cell means no cap")
		assert.equal(capOf("OPEN2"), null, '"unlimited" means no cap')
		assert.equal(capOf("SHUT"), 0, "0 is a cap that admits nobody")

		// The export says the word rather than leaving the cell blank,
		// so the file an administrator edits does not read as an
		// oversight. Either spelling comes back in.
		const exported = await (
			await page.request.get("/admin/api/courses/export")
		).text()
		const capacityCell = (id: string): string | undefined =>
			exported
				.split("\n")
				.find((line): boolean => line.startsWith(`${id},`))
				?.split(",")[4]

		assert.equal(capacityCell("OPEN1"), "unlimited")
		assert.equal(capacityCell("OPEN2"), "unlimited")
		assert.equal(capacityCell("SHUT"), "0")

		// And the table renders the absence rather than the word null.
		await page.reload()
		const row = page.locator("tr", { hasText: "Open one" })
		await row.getByText("0/∞").waitFor()

		for (const id of ["OPEN1", "OPEN2", "SHUT"]) {
			await page.request.delete(`/admin/api/courses/${id}`)
		}
	})

	it("creates a category and shows it without a reload", async (): Promise<void> => {
		const page = await adminPage("#/categories")
		await page.getByText("SPORT").first().waitFor()

		// The selector is scoped to a form, and the rename boxes in the
		// table are not inside one — so these two are the create
		// form's id and name, in that order, once the data tools'
		// own text input (inside a form too) is left out.
		const inputs = page.locator(
			'form input[type="text"]:not(.data-tools *)',
		)
		await inputs.nth(0).fill("ROBOTICS")
		await inputs.nth(1).fill("Robotics")
		await page.getByRole("button", { name: "Add" }).click()

		await page.getByText("ROBOTICS").first().waitFor()

		// Really persisted, not just optimistically rendered.
		const response = await page.request.get("/admin/api/categories")
		const categories = (await response.json()) as SeededCategory[]
		assert.ok(
			categories.some((c): boolean => c.id === "ROBOTICS"),
			`categories = ${categories.map((c): string => c.id).join(", ")}`,
		)
	})

	// Export, edit in a spreadsheet, upload the file you were handed.
	// That is how an administrator works, and it did not work: the
	// export has ten columns and the import wanted four
	// different columns, so the upload was refused on its header — and
	// had it been accepted, an enrollment repeated once per period
	// would have been placed once per period and collided with itself.
	it("re-imports the enrollment file the export produced", async (): Promise<void> => {
		const page = await adminPage("#/enrollments")

		await page.request.post("/admin/api/enrollments", {
			data: {
				course_id: "CH",
				student_ids: [subjects.alice],
				policy: "Pre-coded",
			},
		})

		const exported = await (
			await page.request.get("/admin/api/enrollments/export")
		).text()

		assert.ok(
			exported.includes("student_name"),
			`the export should carry the wide shape: ${exported}`,
		)

		const reimport = async (file = exported): Promise<number> => {
			const result = await page.request.post(
				"/admin/api/enrollments/import",
				{
					multipart: {
						spreadsheet: {
							name: "enrollments.csv",
							mimeType: "text/csv",
							buffer: Buffer.from(file),
						},
					},
				},
			)
			return result.status()
		}

		assert.equal(
			await reimport(),
			204,
			"the export's own file was refused by the import",
		)

		// And again: an unedited re-upload changes nothing, rather
		// than colliding with the rows it placed the first time.
		assert.equal(
			await reimport(),
			204,
			"a second unchanged import should be a no-op",
		)

		const held = (await (
			await page.request.get("/admin/api/enrollments")
		).json()) as Array<{ student_id: string; course_id: string }>
		const chess = held.filter(
			(e): boolean =>
				e.course_id === "CH" && e.student_id === subjects.alice,
		)
		assert.equal(chess.length, 1, "re-importing duplicated the enrollment")

		// Edited, it relabels and locks the enrollment the student already
		// has. A blank cell says nothing, so it changes nothing.
		const stored = async (): Promise<string[]> =>
			(
				(await (
					await page.request.get("/admin/api/enrollments")
				).json()) as Array<{
					student_droppable: boolean
					policy: string
				}>
			).map((e): string => `${String(e.student_droppable)}:${e.policy}`)
		const locked = exported.replaceAll(",true,Pre-coded", ",false,Own pick")
		assert.notEqual(locked, exported)
		assert.equal(await reimport(locked), 204)
		assert.deepEqual(await stored(), ["false:Own pick"])
		assert.equal(
			await reimport(
				`course_id,student_id,student_droppable,policy\nCH,${subjects.alice},,\n`,
			),
			204,
		)
		assert.deepEqual(await stored(), ["false:Own pick"])

		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "CH", student_ids: [subjects.alice] },
		})
	})

	// PowerSchool's file names a student and a course and no policy, so
	// uploading it back must leave the policies alone.
	it("exports for PowerSchool and re-imports that file", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		stack.exec(`
			INSERT INTO course_periods (course_id, period_id) VALUES ('CH', 'WED3');
			INSERT INTO courses (id, name, description, max_students, invite_only,
				teacher, teacher_email, location, term, cost, category_id)
			VALUES ('2VSWIM', 'Swimming', '', 10, FALSE, '', '', '', 'Year', '', 'SPORT');
			INSERT INTO students (id, name, grade_id, legal_sex)
			VALUES ('test.teacher', 'Test Teacher', 'Y9', 'X');
			INSERT INTO enrollments
				(student_id, course_id, student_droppable, policy) VALUES
				('${subjects.alice}', 'CH', TRUE, 'Own pick'),
				('${subjects.alice}', '2VSWIM', FALSE, 'Admin added'),
				('test.teacher', 'CH', FALSE, 'Admin added');
		`)

		try {
			const page = await adminPage("#/enrollments")
			await page.getByText("Data tools", { exact: true }).click()
			const downloading = page.waitForEvent("download")
			await page
				.getByRole("link", { name: "Export for PowerSchool (XLSX)" })
				.click()
			const download = await downloading
			assert.equal(
				download.suggestedFilename(),
				"powerschool_enrollments.xlsx",
			)
			const buffer = readFileSync(await download.path())

			const reimport = async (): Promise<void> => {
				const sent = await page.request.post(
					"/admin/api/enrollments/import",
					{
						multipart: {
							spreadsheet: {
								name: "powerschool_enrollments.xlsx",
								mimeType:
									"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
								buffer,
							},
						},
					},
				)
				assert.equal(sent.status(), 204, await sent.text())
			}
			const held = async (): Promise<string[]> =>
				(
					(await (
						await page.request.get("/admin/api/enrollments")
					).json()) as Array<{
						student_id: string
						course_id: string
						student_droppable: boolean
						policy: string
					}>
				)
					.map(
						(e): string =>
							`${e.student_id}:${e.course_id}:${String(e.student_droppable)}:${e.policy}`,
					)
					.sort()

			await reimport()
			assert.deepEqual(await held(), [
				`${subjects.alice}:2VSWIM:false:Admin added`,
				`${subjects.alice}:CH:true:Own pick`,
				"test.teacher:CH:false:Admin added",
			])

			// Gone from CCA, they come back Pre-coded; the staff test
			// account was never in the file.
			stack.exec("DELETE FROM enrollments")
			await reimport()
			assert.deepEqual(await held(), [
				`${subjects.alice}:2VSWIM:true:Pre-coded`,
				`${subjects.alice}:CH:true:Pre-coded`,
			])
		} finally {
			stack.exec(`
				DELETE FROM enrollments;
				DELETE FROM students WHERE id = 'test.teacher';
				DELETE FROM courses WHERE id = '2VSWIM';
				DELETE FROM course_periods WHERE course_id = 'CH' AND period_id = 'WED3';
			`)
		}
	})

	// A clean file goes straight in; a file with conflicts opens a
	// draft listing every one, and only what the administrator kept
	// is placed. Basketball and Baking both meet on MON1.
	it("holds a conflicting enrollment file as a draft", async (): Promise<void> => {
		const page = await adminPage("#/enrollments")

		// The Data tools panel stays open across imports.
		await page.getByText("Data tools", { exact: true }).click()
		const upload = async (name: string, csv: string): Promise<void> => {
			await page.getByLabel("Import CSV or XLSX").setInputFiles({
				name,
				mimeType: "text/csv",
				buffer: Buffer.from(
					`course_id,student_id,student_droppable,policy
${csv}`,
				),
			})
			await page
				.getByRole("button", { name: "Import into enrollments" })
				.click()
		}

		const held = async (): Promise<string[]> =>
			(
				(await (
					await page.request.get("/admin/api/enrollments")
				).json()) as Array<{
					student_id: string
					course_id: string
				}>
			)
				.map((e): string => `${e.student_id}:${e.course_id}`)
				.sort()

		await upload("clean.csv", `CH,${subjects.bob},true,Pre-coded\n`)
		await page.getByRole("cell", { name: subjects.bob }).first().waitFor()
		assert.equal(
			await page.getByRole("dialog").count(),
			0,
			"a clean file opened a draft",
		)
		assert.deepEqual(await held(), [`${subjects.bob}:CH`])

		await upload(
			"conflicts.csv",
			`BB,${subjects.alice},true,Pre-coded\n` +
				`BK,${subjects.alice},true,Pre-coded\n` +
				`CH,${subjects.alice},true,Pre-coded\n` +
				"CH,s9999,true,Pre-coded\n",
		)
		const dialog = page.getByRole("dialog")
		await dialog.getByText("1 conflict in this file").waitFor()
		await dialog.getByText("s9999").waitFor()

		const send = dialog.getByRole("button", { name: "Upload" })
		await dialog
			.getByText("0 of 1 decided; 1 will wait as a draft")
			.waitFor()
		await dialog.getByLabel(/Keep Basketball/).check()
		await dialog.getByText("1 of 1 decided", { exact: true }).waitFor()
		await send.click()
		await dialog.waitFor({ state: "detached" })

		// The upload finishes after the dialog closes.
		for (let i = 0; i < 50 && (await held()).length !== 3; i++) {
			await page.waitForTimeout(100)
		}
		assert.deepEqual(await held(), [
			`${subjects.alice}:BB`,
			`${subjects.alice}:CH`,
			`${subjects.bob}:CH`,
		])

		await page.request.delete("/admin/api/enrollments", {
			data: {
				course_id: "CH",
				student_ids: [subjects.alice, subjects.bob],
			},
		})
		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "BB", student_ids: [subjects.alice] },
		})
	})

	// A clash kept on purpose — one student on two teams that share a
	// slot — and then found again later from the enrollments list, to
	// email the student and settle it once they answer.
	it("keeps both sides of a clash and lists it to revisit", async (): Promise<void> => {
		assert.ok(harness !== null)
		const context = await harness.contextFor("admin", subjects.admin)
		await context.grantPermissions(["clipboard-read", "clipboard-write"])
		const page = await context.newPage()
		await page.goto("/admin/#/enrollments")

		await page.getByText("Data tools", { exact: true }).click()
		const showClashes = page.getByRole("button", { name: /clashes/ })
		await page.getByRole("button", { name: "No clashes" }).waitFor()

		await page.getByLabel("Import CSV or XLSX").setInputFiles({
			name: "teams.csv",
			mimeType: "text/csv",
			buffer: Buffer.from(
				`course_id,student_id,student_droppable,policy
BB,${subjects.alice},true,Pre-coded
BK,${subjects.alice},true,Pre-coded
CH,${subjects.bob},true,Pre-coded
`,
			),
		})
		await page
			.getByRole("button", { name: "Import into enrollments" })
			.click()
		const dialog = page.getByRole("dialog")
		await dialog.getByText("1 conflict in this file").waitFor()
		await dialog.getByLabel("Keep both anyway").check()
		await dialog.getByRole("button", { name: "Upload" }).click()
		await dialog.waitFor({ state: "detached" })

		await page
			.getByRole("button", { name: "Show clashes (1 student)" })
			.waitFor()
		await showClashes.click()
		await page.getByText("2 of 3 enrollments shown").waitFor()
		assert.equal(await page.getByText("Clash", { exact: true }).count(), 2)
		assert.equal(
			await page.getByRole("cell", { name: subjects.bob }).count(),
			0,
			"an enrollment without a clash was listed as one",
		)

		// One address per student, however many of their rows clash.
		await page
			.getByRole("button", { name: "Copy students’ email addresses" })
			.click()
		await page.getByText("Copied 1.").waitFor()
		assert.equal(
			await page.evaluate((): Promise<string> =>
				navigator.clipboard.readText(),
			),
			`${subjects.alice}@stu.ykpaoschool.cn`,
		)

		// The clipboard already holds this address from the copy above.
		await page.evaluate(() => navigator.clipboard.writeText("stale"))
		await page.getByLabel("Select all filtered enrollments").check()
		await page
			.getByRole("button", { name: "Copy selected student emails" })
			.click()
		await clipboardHolds(page, `${subjects.alice}@stu.ykpaoschool.cn`)

		// Settled: dropping one side empties the list.
		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "BK", student_ids: [subjects.alice] },
		})
		await page.getByRole("button", { name: "No clashes" }).waitFor()

		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "BB", student_ids: [subjects.alice] },
		})
		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "CH", student_ids: [subjects.bob] },
		})
	})

	// A conflict put off until the student answers: the clean rows go in
	// now, the clashing pair waits on the server — not enrolled — and
	// resuming brings it back through the same draft.
	it("sets an undecided conflict aside, copies the student's address, and resumes it later", async (): Promise<void> => {
		assert.ok(harness !== null)
		const context = await harness.contextFor("admin", subjects.admin)
		await context.grantPermissions(["clipboard-read", "clipboard-write"])
		const page = await context.newPage()
		await page.goto("/admin/#/enrollments")
		const held = async (): Promise<string[]> =>
			(
				(await (
					await page.request.get("/admin/api/enrollments")
				).json()) as Array<{
					student_id: string
					course_id: string
					student_droppable: boolean
				}>
			)
				.map(
					(e): string =>
						`${e.student_id}:${e.course_id}${e.student_droppable ? "" : ":locked"}`,
				)
				.sort()
		const waiting = async (): Promise<number> =>
			(
				(await (
					await page.request.get("/admin/api/enrollments/pending")
				).json()) as unknown[]
			).length

		await page.getByText("Data tools", { exact: true }).click()
		await page.getByLabel("Import CSV or XLSX").setInputFiles({
			name: "teams.csv",
			mimeType: "text/csv",
			buffer: Buffer.from(
				`course_id,student_id,student_droppable,policy
BB,${subjects.alice},true,Pre-coded
BK,${subjects.alice},false,Pre-coded
CH,${subjects.bob},true,Pre-coded
`,
			),
		})
		await page
			.getByRole("button", { name: "Import into enrollments" })
			.click()
		const dialog = page.getByRole("dialog")
		await dialog.getByText("1 conflict in this file").waitFor()

		// The student to email about it, one click from the conflict.
		await dialog
			.getByRole("button", { name: `Copy email of ${subjects.alice}` })
			.click()
		await page.getByText("Copied 1.").waitFor()
		assert.equal(
			await page.evaluate((): Promise<string> =>
				navigator.clipboard.readText(),
			),
			`${subjects.alice}@stu.ykpaoschool.cn`,
		)

		// Nothing chosen is deciding later.
		await dialog.getByRole("button", { name: "Upload" }).click()
		await dialog.waitFor({ state: "detached" })

		const resolve = page.getByRole("button", {
			name: "Resolve conflicts in teams.csv",
		})
		await resolve.waitFor()
		assert.deepEqual(await held(), [`${subjects.bob}:CH`])
		assert.equal(await waiting(), 2)

		// The student answered: they need both.
		await resolve.click()
		await dialog.getByText("1 conflict in this file").waitFor()
		await dialog.getByLabel("Keep both anyway").check()
		await dialog.getByRole("button", { name: "Upload" }).click()
		await resolve.waitFor({ state: "detached" })
		assert.deepEqual(await held(), [
			`${subjects.alice}:BB`,
			`${subjects.alice}:BK:locked`,
			`${subjects.bob}:CH`,
		])
		assert.equal(await waiting(), 0)

		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "BB", student_ids: [subjects.alice] },
		})
		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "BK", student_ids: [subjects.alice] },
		})
		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "CH", student_ids: [subjects.bob] },
		})
	})

	// Walking away from the dialog loses nothing and imports nothing:
	// the whole file waits as the draft until it is resumed or thrown
	// away.
	it("keeps a closed import as a draft and can discard it", async (): Promise<void> => {
		const page = await adminPage("#/enrollments")
		const count = async (path: string): Promise<number> =>
			((await (await page.request.get(path)).json()) as unknown[] | null)
				?.length ?? 0

		await page.getByText("Data tools", { exact: true }).click()
		await page.getByLabel("Import CSV or XLSX").setInputFiles({
			name: "teams.csv",
			mimeType: "text/csv",
			buffer: Buffer.from(
				`course_id,student_id,student_droppable,policy
BB,${subjects.alice},true,Pre-coded
BK,${subjects.alice},true,Pre-coded
CH,${subjects.bob},true,Pre-coded
CH,s9999,true,Pre-coded
`,
			),
		})
		await page
			.getByRole("button", { name: "Import into enrollments" })
			.click()
		const dialog = page.getByRole("dialog")
		await dialog.getByText("1 conflict in this file").waitFor()
		await page.keyboard.press("Escape")
		await dialog.waitFor({ state: "detached" })

		// Every real row, the clean one included; the unknown student
		// cannot be kept.
		await page
			.getByRole("button", { name: "Resolve conflicts in teams.csv" })
			.waitFor()
		assert.equal(await count("/admin/api/enrollments"), 0)
		assert.equal(await count("/admin/api/enrollments/pending"), 3)

		await page
			.getByRole("button", { name: "Discard the draft teams.csv" })
			.click()
		await page
			.getByRole("button", {
				name: "Confirm discard of the draft teams.csv",
			})
			.click()
		await page.getByText("Discarded teams.csv.").waitFor()
		assert.equal(await count("/admin/api/enrollments/pending"), 0)
		assert.equal(await count("/admin/api/enrollments"), 0)
	})

	// A card's window boxes are seeded when the card is built and then
	// belong to whoever is typing, which is right for a box someone is
	// typing in and wrong for one nobody has touched: it holds a value
	// that was true when the page loaded, and sending it back reverts
	// whatever happened in between.
	//
	// Two administrators is the ordinary case here — one setting the
	// opening date while another closes a grade — and neither of them
	// sees it happen, because the write succeeds and the value it puts
	// back is one that had genuinely been there.
	it("does not revert another administrator's window edit", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		const page = await adminPage("#/grades")
		// The card is titled by the grade's id; its name lives in an
		// editable box, not in the heading.
		await page.getByRole("heading", { name: "Y9" }).waitFor()

		// Somebody else moves the opening time, from outside this page.
		stack.exec(
			`UPDATE grades SET opens_at = '2030-01-01T00:00:00Z',
				closes_at = NULL WHERE id = 'Y9'`,
		)

		// This administrator, whose card still shows the old opening,
		// sets a closing date.
		const card = page.locator("article.card", { hasText: "Y9" }).first()
		const closes = card.getByLabel("Window closes for Y9")
		await closes.fill("2031-06-30T12:00")
		await closes.blur()

		// Wait for the write to land and the list to come back.
		await card.getByText(/2031/).waitFor()

		const grades = (await (
			await page.request.get("/admin/api/grades")
		).json()) as Array<{ id: string; opens_at: string | null }>
		const y9 = grades.find((g): boolean => g.id === "Y9")
		assert.ok(y9 !== undefined)
		assert.ok(
			y9.opens_at?.startsWith("2030") === true,
			`the other administrator's opening time was reverted to ${String(y9.opens_at)}`,
		)

		// Put the fixture back: open now, no close.
		stack.exec(
			`UPDATE grades SET opens_at = now() - interval '1 hour',
				closes_at = NULL WHERE id = 'Y9'`,
		)
	})

	// An input the browser owns keeps a rejected number sitting in
	// the box next to a grade that does not have it — indefinitely,
	// because the value behind the box never changed and the framework
	// has no reason to touch the DOM.
	it("puts a refused number back to what the server has", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		const page = await adminPage("#/grades")
		await page.getByRole("heading", { name: "Y9" }).waitFor()

		// Alice takes a course, so lowering the cap to zero strands
		// her and the write comes back asking to be confirmed.
		await page.request.post("/admin/api/enrollments", {
			data: {
				course_id: "CH",
				student_ids: [subjects.alice],
				policy: "Pre-coded",
			},
		})

		const card = page.locator("article.card", { hasText: "Y9" }).first()
		const budget = card.getByLabel("Period budget for Y9")
		const asStored = await budget.inputValue()

		await budget.fill("0")
		await budget.blur()

		// Decline the confirmation.
		await page.getByRole("button", { name: /Cancel/ }).click()

		// The box must go back to what the grade actually has, rather
		// than keeping the number the administrator declined.
		const deadline = Date.now() + 5000
		let settled = await budget.inputValue()
		while (settled !== asStored && Date.now() < deadline) {
			await page.waitForTimeout(100)
			settled = await budget.inputValue()
		}

		assert.equal(
			settled,
			asStored,
			"the box kept a value the administrator declined",
		)

		await page.request.delete("/admin/api/enrollments", {
			data: { course_id: "CH", student_ids: [subjects.alice] },
		})
		void stack
	})

	// A CEL expression that does not compile shows every row, which is
	// right — a half-typed expression should not blank the table under
	// the cursor. What is not right is offering to act on those rows
	// in bulk: an administrator who narrows two hundred courses to
	// three, mistypes, then selects all and deletes takes the whole
	// catalogue. The error is on the screen, but so is every row, and
	// a table that looks unfiltered because the filter is broken looks
	// exactly like one that is unfiltered because nothing was typed.
	it("will not bulk-act on a list a broken filter failed to narrow", async (): Promise<void> => {
		const page = await adminPage("#/courses")
		await page.getByText("Basketball").waitFor()

		await page.getByLabel("Filter mode").selectOption("cel")

		const box = page.getByLabel("Filter", { exact: true })
		await box.fill('name.startsWith("Bas")')

		const selectAll = page.getByLabel("Select all filtered courses")
		await selectAll.waitFor()
		assert.equal(
			await selectAll.isDisabled(),
			false,
			"a working filter should still allow selecting its rows",
		)

		const narrowed = await page.locator("tbody tr").count()
		assert.equal(narrowed, 1, "the filter should have narrowed the list")

		// Now break it.
		await box.fill('name.startsWith("Bas"')

		// Every row is back...
		await page.waitForFunction(
			(): boolean => document.querySelectorAll("tbody tr").length > 1,
			undefined,
			{ timeout: 5000 },
		)

		// ...and selecting them all is not on offer.
		assert.equal(
			await selectAll.isDisabled(),
			true,
			"select-all was offered over a list the filter failed to narrow",
		)
	})

	it("keeps a course's planning and adds a student from its row", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		const page = await adminPage("#/courses")

		try {
			const row = page.locator("tr", { hasText: "Chess" })
			const keep = row.getByLabel("Keep Chess for the next block")
			const status = row.getByLabel("Status for Chess")
			await keep.waitFor()

			const kept = page.waitForResponse((r): boolean =>
				r.url().endsWith("/admin/api/courses/CH/planning"),
			)
			await keep.click()
			assert.equal((await kept).status(), 204)
			const reviewed = page.waitForResponse((r): boolean =>
				r.url().endsWith("/admin/api/courses/CH/planning"),
			)
			await status.selectOption("Approved")
			assert.equal((await reviewed).status(), 204)

			await page.reload()
			await keep.waitFor()
			assert.equal(await keep.isChecked(), true, "Keep did not persist")
			assert.equal(
				await status.inputValue(),
				"Approved",
				"Status did not persist",
			)

			const unknown = await page.request.put(
				"/admin/api/courses/CH/planning",
				{ data: { review_status: "Maybe" } },
			)
			assert.equal(unknown.status(), 400, "an unknown status was stored")

			await row
				.getByRole("button", { name: "Add student to Chess" })
				.click()
			const dialog = page.getByRole("dialog", {
				name: "Add student to Chess",
			})
			const students = dialog.getByLabel("Students", { exact: true })
			await students.waitFor()
			await dialog
				.getByText("Loading students…")
				.waitFor({ state: "detached" })
			await students.fill("Alice Example")
			await students.press("Enter")
			// Left open, the list would cover the Place button.
			await page.getByRole("listbox").waitFor({ state: "hidden" })
			await dialog
				.getByRole("list", { name: "Selected students" })
				.getByText("Alice Example")
				.waitFor()
			await dialog
				.getByRole("button", { name: "Place 1 student" })
				.click()
			await page.getByText("Placed 1 student in Chess.").waitFor()
			await dialog.waitFor({ state: "detached" })

			await page.goto("/admin/#/enrollments?q=course:CH")
			const enrollment = page.locator("tr", { hasText: subjects.alice })
			await enrollment.waitFor()
			// Staff placements default to Admin added.
			assert.match(await enrollment.innerText(), /\bAdmin added\b/)

			await page.goto("/admin/#/courses")
			await row
				.getByRole("button", { name: "Add student to Chess" })
				.click()
			await dialog
				.getByText("Loading students…")
				.waitFor({ state: "detached" })
			await students.fill("Alice Example")
			const option = page.getByRole("option", { name: /Alice Example/ })
			assert.match(await option.innerText(), /Already enrolled/)
			assert.equal(await option.getAttribute("aria-disabled"), "true")
			await students.press("Enter")
			await dialog.getByText(/Already enrolled in Chess/).waitFor()
			assert.equal(
				await dialog
					.getByRole("button", { name: "Place students" })
					.isDisabled(),
				true,
				"an enrolled student was queued for placement",
			)
		} finally {
			await page.request.delete("/admin/api/enrollments", {
				data: { course_id: "CH", student_ids: [subjects.alice] },
			})
			stack.exec(
				`UPDATE courses SET keep_for_next_block = false,
					review_status = 'Not reviewed' WHERE id = 'CH'`,
			)
		}
	})

	// A school has hundreds of students, and a browser-drawn suggestion
	// list for all of them runs the height of the screen.
	it("places the student the admin meant, and says why it will not", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		stack.exec(
			`INSERT INTO students (id, name, grade_id, legal_sex) VALUES
				('s9201', 'Bob Example', 'Y9', 'M'),
				('s9202', 'Pupil Zeller', 'Y9', 'F'),
				('s9203', 'Pupil Zeller', 'Y9', 'F')`,
		)
		const page = await adminPage("#/enrollments")
		try {
			await page.request.post("/admin/api/enrollments", {
				data: {
					course_id: "CH",
					student_ids: [subjects.alice],
					policy: "Admin added",
					accept: [],
				},
			})
			await page.reload()
			const students = page.getByLabel("Students", { exact: true })
			const course = page.getByLabel("Course", { exact: true })
			const queued = page.getByRole("list", { name: "Selected students" })
			const place = page.getByRole("button", { name: /^Place/ })
			await students.waitFor()
			await page
				.getByText("Loading students…")
				.waitFor({ state: "detached" })

			await students.fill("Bob Example")
			await students.press("Enter")
			await page
				.getByText("2 students are called “Bob Example”")
				.waitFor()

			await students.fill("Zeller")
			await students.press("ArrowDown")
			await students.press("ArrowDown")
			const highlighted = page
				.getByRole("listbox")
				.getByRole("option", { selected: true })
			assert.match(await highlighted.innerText(), /s9203/)
			const put = await page.request.put("/admin/api/students", {
				data: {
					students: [
						{
							id: "s9200",
							name: "Pupil Zeller",
							grade_id: "Y9",
							legal_sex: "F",
						},
					],
					accept: [],
				},
			})
			assert.ok(put.ok(), `upsert answered ${String(put.status())}`)
			await page.getByRole("option", { name: /s9200/ }).waitFor()
			assert.match(
				await highlighted.innerText(),
				/s9203/,
				"a roster refresh moved the highlight to another student",
			)
			await students.press("Enter")
			await queued.getByText("s9203").waitFor()
			assert.equal(await queued.getByText("s9200").count(), 0)

			await students.fill(subjects.alice)
			await students.press("Enter")
			await course.click()
			await course.fill("Chess")
			await course.press("ArrowDown")
			await course.press("Enter")
			await queued
				.locator("li", { hasText: subjects.alice })
				.getByText("Already enrolled")
				.waitFor()
			assert.equal(
				await place.isDisabled(),
				true,
				"Place would fail the batch on a student Chess already holds",
			)
			await page
				.getByRole("button", { name: "Remove Alice Example" })
				.click()

			await course.fill("Nope")
			await course.press("Enter")
			const error = page.getByRole("alert")
			await error.waitFor()
			await page.getByRole("heading", { name: "Enrollments" }).click()
			await error.waitFor({ state: "hidden" })
			await course.fill("Ba")
			const list = page.getByRole("listbox")
			await list.waitFor()
			const field = await course.boundingBox()
			const drawn = await list.boundingBox()
			assert.ok(field !== null && drawn !== null)
			assert.ok(
				Math.abs(drawn.y - (field.y + field.height)) < 24 &&
					Math.abs(drawn.x - field.x) < 24,
				`after an error the course list is drawn at ${String(drawn.x)},${String(drawn.y)}, away from its box`,
			)
		} finally {
			await page.request.delete("/admin/api/enrollments", {
				data: { course_id: "CH", student_ids: [subjects.alice] },
			})
			stack.exec("DELETE FROM students WHERE id LIKE 's92__'")
		}
	})

	it("offers students in a bounded list driven from the keyboard", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		const values = Array.from(
			{ length: 40 },
			(_, i): string =>
				`('s${String(9100 + i)}', 'Pupil${String(i)} Quillon', 'Y9', 'F')`,
		)
		stack.exec(
			`INSERT INTO students (id, name, grade_id, legal_sex) VALUES ${values.join(", ")}`,
		)

		try {
			const page = await adminPage("#/enrollments")
			const students = page.getByLabel("Students", { exact: true })
			await students.waitFor()
			await page
				.getByText("Loading students…")
				.waitFor({ state: "detached" })
			await students.fill("Quillon")

			const listbox = page.getByRole("listbox")
			await listbox.waitFor({ timeout: 5000 })
			const box = await listbox.boundingBox()
			const viewport = page.viewportSize()
			assert.ok(box !== null && viewport !== null)
			assert.ok(
				box.height <= 300,
				`the list is ${String(box.height)}px tall`,
			)
			assert.ok(
				box.y >= 0 &&
					box.x >= 0 &&
					box.y + box.height <= viewport.height &&
					box.x + box.width <= viewport.width,
				"the list runs off the screen",
			)
			assert.ok(
				await listbox.evaluate(
					(el): boolean => el.scrollHeight > el.clientHeight,
				),
				"forty matches should scroll",
			)

			await students.press("ArrowDown")
			const active = listbox.getByRole("option", { selected: true })
			const name = (await active.innerText()).split("\n")[0] ?? ""
			assert.match(name, /Quillon/)
			await students.press("Enter")
			await page
				.getByRole("list", { name: "Selected students" })
				.getByText(name)
				.waitFor()
			assert.equal(await students.inputValue(), "")

			await page.goto("/admin/#/courses")
			const addToChess = page
				.locator("tr", { hasText: "Chess" })
				.getByRole("button", { name: "Add student to Chess" })
			const dialog = page.getByRole("dialog", {
				name: "Add student to Chess",
			})
			const inDialog = dialog.getByLabel("Students", { exact: true })
			await addToChess.click()
			await dialog
				.getByText("Loading students…")
				.waitFor({ state: "detached" })
			await dialog.getByRole("button", { name: "Cancel" }).click()
			await dialog.waitFor({ state: "detached", timeout: 2000 })

			await addToChess.click()
			await inDialog.waitFor()
			await inDialog.fill("Quillon")
			const list = page.getByRole("listbox")
			await list.waitFor({ timeout: 5000 })
			assert.ok(
				await list.evaluate((el): boolean => {
					const r = el.getBoundingClientRect()
					const top = document.elementFromPoint(
						r.x + r.width / 2,
						r.y + r.height / 2,
					)
					return top !== null && el.contains(top)
				}),
				"the list is hidden under the dialog",
			)
			await inDialog.press("Escape")
			await list.waitFor({ state: "hidden" })
			assert.equal(
				await dialog.isVisible(),
				true,
				"Escape on the open list closed the dialog",
			)
		} finally {
			stack.exec("DELETE FROM students WHERE id LIKE 's91__'")
		}
	})

	// P2: Keep all clashes at once, and raise a full course's capacity
	// to fit kept rows during import, landing rows as Pre-coded.
	it("keeps all clashes at once and raises capacity for full courses during import", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		const page = await adminPage("#/enrollments")
		const origCap = (
			(await (
				await page.request.get("/admin/api/courses")
			).json()) as SeededCourse[]
		).find((c): boolean => c.id === "BB")?.max_students

		stack.exec("UPDATE courses SET max_students = 1 WHERE id = 'BB'")

		try {
			await page.getByText("Data tools", { exact: true }).click()
			await page.getByLabel("Import CSV or XLSX").setInputFiles({
				name: "precoded.csv",
				mimeType: "text/csv",
				buffer: Buffer.from(
					`course_id,student_id,student_droppable,policy
BB,${subjects.alice},true,
BK,${subjects.alice},true,
BB,${subjects.bob},true,
BK,${subjects.bob},true,
`,
				),
			})
			await page
				.getByRole("button", { name: "Import into enrollments" })
				.click()

			const dialog = page.getByRole("dialog")
			await dialog.getByText("3 conflicts in this file").waitFor()

			// One click keeps every clash; one click raises capacity for
			// every full-course row.
			await dialog
				.getByRole("button", { name: "Keep all clashes" })
				.click()
			await dialog
				.getByRole("button", {
					name: "Raise capacity for all full courses",
				})
				.click()
			await dialog.getByText("3 of 3 decided", { exact: true }).waitFor()
			await dialog.getByRole("button", { name: "Upload" }).click()
			await dialog.waitFor({ state: "detached" })
			await page
				.getByText(/Imported precoded\.csv into enrollments/)
				.waitFor()

			const enrollments = (await (
				await page.request.get("/admin/api/enrollments")
			).json()) as Array<{
				student_id: string
				course_id: string
				policy: string
			}>
			assert.equal(enrollments.length, 4)
			for (const e of enrollments) {
				assert.equal(e.policy, "Pre-coded")
			}

			const courses = (await (
				await page.request.get("/admin/api/courses")
			).json()) as SeededCourse[]
			assert.equal(
				courses.find((c): boolean => c.id === "BB")?.max_students,
				2,
				"BB capacity should have been raised to fit both kept students",
			)
		} finally {
			stack.exec(
				"DELETE FROM enrollments WHERE course_id IN ('BB', 'BK')",
			)
			stack.exec(
				`UPDATE courses SET max_students = ${origCap === null || origCap === undefined ? "NULL" : String(origCap)} WHERE id = 'BB'`,
			)
		}
	})

	// A course has one capacity, so whether to raise it is one answer for
	// everyone kept in it, not one per student that depends on file order.
	it("raises a full course for all its kept students or for none", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		const page = await adminPage("#/enrollments")
		const courses = async (): Promise<SeededCourse[]> =>
			(await (
				await page.request.get("/admin/api/courses")
			).json()) as SeededCourse[]
		const origCap = (await courses()).find(
			(c): boolean => c.id === "BB",
		)?.max_students

		stack.exec("UPDATE courses SET max_students = 0 WHERE id = 'BB'")

		try {
			await page.getByText("Data tools", { exact: true }).click()
			await page.getByLabel("Import CSV or XLSX").setInputFiles({
				name: "full.csv",
				mimeType: "text/csv",
				buffer: Buffer.from(
					`course_id,student_id,student_droppable,policy
BB,${subjects.alice},,
BB,${subjects.bob},,
`,
				),
			})
			await page
				.getByRole("button", { name: "Import into enrollments" })
				.click()

			const dialog = page.getByRole("dialog")
			await dialog.getByText("2 conflicts in this file").waitFor()
			const raise = dialog.getByLabel("Keep and raise capacity")
			const keep = dialog.getByLabel("Keep without raising capacity")
			const drop = dialog.getByLabel("Drop", { exact: true })

			await drop.nth(0).check()
			await keep.nth(1).check()
			assert.ok(
				await drop.nth(0).isChecked(),
				"a dropped student was brought back",
			)

			await keep.nth(0).check()
			await raise.nth(1).check()
			assert.ok(
				await raise.nth(0).isChecked(),
				"one course was left with two answers about its capacity",
			)

			await dialog.getByRole("button", { name: "Upload" }).click()
			await dialog.waitFor({ state: "detached" })
			await page
				.getByText(/Imported full\.csv into enrollments/)
				.waitFor()

			assert.equal(
				(await courses()).find((c): boolean => c.id === "BB")
					?.max_students,
				2,
			)
			const held = (await (
				await page.request.get("/admin/api/enrollments")
			).json()) as Array<{ student_droppable: boolean }>
			assert.deepEqual(
				held.map((e): boolean => e.student_droppable),
				[true, true],
				"a blank lock cell locked the student in",
			)
		} finally {
			stack.exec("DELETE FROM enrollments WHERE course_id = 'BB'")
			stack.exec(
				`UPDATE courses SET max_students = ${origCap === null || origCap === undefined ? "NULL" : String(origCap)} WHERE id = 'BB'`,
			)
		}
	})

	// P2: Manual placement into a full course offers to raise capacity
	// right from the confirmation dialog.
	it("offers to raise capacity when manually placing into a full course", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness
		const page = await adminPage("#/enrollments")
		const origCap = (
			(await (
				await page.request.get("/admin/api/courses")
			).json()) as SeededCourse[]
		).find((c): boolean => c.id === "CH")?.max_students

		stack.exec("UPDATE courses SET max_students = 1 WHERE id = 'CH'")
		await page.request.post("/admin/api/enrollments", {
			data: {
				course_id: "CH",
				student_ids: [subjects.alice],
				policy: "Pre-coded",
			},
		})

		try {
			await page.reload()
			const students = page.getByLabel("Students", { exact: true })
			const course = page.getByLabel("Course", { exact: true })
			await students.waitFor()
			await page
				.getByText("Loading students…")
				.waitFor({ state: "detached" })

			await students.fill(subjects.bob)
			await students.press("Enter")
			await course.fill("CH")
			await page.getByRole("option", { name: /Chess/ }).click()
			await page.getByRole("button", { name: "Place 1 student" }).click()

			const dialog = page.getByRole("dialog", {
				name: /This would break 1 rule/,
			})
			await dialog.waitFor()
			await dialog
				.getByRole("button", { name: "Continue & raise capacity" })
				.click()
			await dialog.waitFor({ state: "detached" })
			await page.getByText("Placed 1 student in Chess.").waitFor()

			const courses = (await (
				await page.request.get("/admin/api/courses")
			).json()) as SeededCourse[]
			assert.equal(
				courses.find((c): boolean => c.id === "CH")?.max_students,
				2,
			)

			const enrollments = (await (
				await page.request.get("/admin/api/enrollments")
			).json()) as Array<{
				student_id: string
				course_id: string
				policy: string
			}>
			const bob = enrollments.find(
				(e): boolean =>
					e.student_id === subjects.bob && e.course_id === "CH",
			)
			assert.equal(bob?.policy, "Admin added")
		} finally {
			stack.exec("DELETE FROM enrollments WHERE course_id = 'CH'")
			stack.exec(
				`UPDATE courses SET max_students = ${origCap === null || origCap === undefined ? "NULL" : String(origCap)} WHERE id = 'CH'`,
			)
		}
	})
})
