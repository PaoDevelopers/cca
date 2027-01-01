// The websocket path, which nothing else covers end to end.
//
// internal/web/websocket_test.go checks the hub's bookkeeping in
// isolation and the browser tests above never involve a second party.
// This one enrolls as Bob and asserts that Alice's already-open page
// updates on its own — so it exercises the enrolment handler marking
// the course dirty, the refresher reading the new count, the hub's
// versioned fan-out, the frame format, and the client that parses it.

import assert from "node:assert/strict"
import { after, afterEach, before, describe, it } from "node:test"
import { startHarness, subjects, type Harness } from "./harness.js"

describe("realtime", (): void => {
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

	it("updates an open page when another student takes a seat", async (): Promise<void> => {
		// before() throws if the stack could not be built, so by here it
		// is always present; this is for the type, not for control flow.
		assert.ok(harness !== null)

		const aliceContext = await harness.contextFor("student", subjects.alice)
		const alice = await aliceContext.newPage()
		await alice.goto("/student/")

		// The nav only renders once the page is signed in and loaded, so
		// a timeout here means the page was not the app at all. Say what
		// it was instead of leaving a bare locator timeout.
		try {
			await alice.getByRole("button", { name: /All courses/ }).click()
		} catch (err) {
			throw new Error(
				`${String(err)}\n--- alice's page ---\n${await harness.describe(alice)}`,
			)
		}

		const basketball = alice.locator("article.card", {
			hasText: "Basketball",
		})
		await basketball.getByText("0/2").waitFor()

		// Bob enrols in his own session. Alice never reloads.
		const bobContext = await harness.contextFor("student", subjects.bob)
		const bob = await bobContext.newPage()
		await bob.goto("/student/")
		await bob.getByRole("button", { name: /All courses/ }).click()
		await bob
			.locator("article.card", { hasText: "Basketball" })
			.getByRole("button", { name: /Enroll\b.*\bin Basketball/ })
			.click()
		await bob
			.getByRole("button", { name: /Your selections \(1\)/ })
			.waitFor()

		// Arrives over the socket as course_count_update, not by polling.
		await basketball.getByText("1/2").waitFor({ timeout: 10_000 })

		const seats = await basketball.innerText()
		assert.match(seats, /1\/2/)

		await bob.getByRole("button", { name: /Your selections/ }).click()
		await bob.getByRole("button", { name: /Drop\b.*\bBasketball/ }).click()
		await bob
			.getByRole("button", { name: /Confirm dropping Basketball/ })
			.click()

		// And back down again, so the fan-out is not a one-way effect.
		await basketball.getByText("0/2").waitFor({ timeout: 10_000 })

		await aliceContext.close()
		await bobContext.close()
	})

	// Capacity is the one verdict another student's enrollment changes,
	// and the page derives it from the live count rather than re-reading
	// its eligibility map: one read per open page per filled course was
	// what overloaded the database in a busy window.
	it("marks a course full from the live count, without re-reading eligibility", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		stack.exec("UPDATE courses SET max_students = 1 WHERE id = 'BB'")

		try {
			const aliceContext = await stack.contextFor(
				"student",
				subjects.alice,
			)
			const alice = await aliceContext.newPage()
			await alice.goto("/student/")
			await alice.getByRole("button", { name: /All courses/ }).click()
			const basketball = alice.locator("article.card", {
				hasText: "Basketball",
			})
			await basketball.getByText("0/1").waitFor()

			let eligibilityReads = 0
			alice.on("request", (request): void => {
				if (request.url().endsWith("/student/api/eligibility")) {
					eligibilityReads++
				}
			})

			const bobContext = await stack.contextFor("student", subjects.bob)
			const bob = await bobContext.newPage()
			await bob.goto("/student/")
			await bob.getByRole("button", { name: /All courses/ }).click()
			await bob
				.locator("article.card", { hasText: "Basketball" })
				.getByRole("button", { name: /Enroll\b.*\bin Basketball/ })
				.click()

			// The server's wording, from the count alone.
			await basketball
				.getByText("BB is full (1/1)")
				.waitFor({ timeout: 10_000 })

			await bob.getByRole("button", { name: /Your selections/ }).click()
			await bob
				.getByRole("button", { name: /Drop\b.*\bBasketball/ })
				.click()
			await bob
				.getByRole("button", { name: /Confirm dropping Basketball/ })
				.click()

			await basketball.getByText("0/1").waitFor({ timeout: 10_000 })
			assert.equal(await basketball.getByText(/is full/).count(), 0)
			assert.equal(
				eligibilityReads,
				0,
				"a seat change re-read eligibility",
			)

			await aliceContext.close()
			await bobContext.close()
		} finally {
			stack.exec("DELETE FROM enrollments WHERE course_id = 'BB'")
			stack.exec("UPDATE courses SET max_students = 2 WHERE id = 'BB'")
		}
	})

	// Everything sent while the socket was down is gone: the hub keeps
	// no per-client queue, and the snapshot a reconnecting client gets
	// covers the counts and nothing else. So an invalidation that
	// happened in the gap is never delivered, and the page keeps
	// showing what it showed before the gap — indefinitely.
	//
	// The window opening is the case that matters. A student whose
	// laptop slept through it comes back to a page that still says
	// enrollment is closed, and nothing on it will ever say otherwise.
	it("reloads what it missed after the socket comes back", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		// Start closed, so there is something to miss.
		stack.exec(
			`UPDATE grades SET opens_at = NULL, closes_at = NULL
			WHERE id = 'Y9'`,
		)

		const context = await stack.contextFor("student", subjects.alice)
		const page = await context.newPage()
		await page.goto("/student/")
		await page.getByRole("button", { name: /All courses/ }).click()
		await page
			.getByText(/Enrollment closed/)
			.first()
			.waitFor()

		// The window opens while nobody is listening for it.
		stack.exec(
			`UPDATE grades SET opens_at = now() - interval '1 hour',
				closes_at = NULL WHERE id = 'Y9'`,
		)

		// Take the network away and give it back, which is what a real
		// gap is: a laptop lid, a wifi handover, a NAT timeout. The
		// socket closes, the page notices, and reconnecting is the
		// only thing that can repair it.
		//
		// This used to be done by opening sockets until the per-identity
		// cap evicted this page's. That no longer works, and should
		// not: an evicted socket is now closed with a code the client
		// deliberately does not retry, because retrying it evicted the
		// next oldest and the churn never ended.
		await context.setOffline(true)
		await page.waitForFunction(
			(): boolean => !navigator.onLine,
			undefined,
			{ timeout: 5000 },
		)
		await context.setOffline(false)

		// Nothing invalidated the page's grades — that frame was sent
		// while it was offline, if at all. Only the reconnect resync
		// can bring it back.
		await page
			.getByRole("button", { name: /Enroll\b.*\bin Chess/ })
			.waitFor({ timeout: 20_000 })
	})

	// Every open page asks for the grades at the instant the window
	// opens, which is when a read is most likely to be refused, and that
	// one read is the only thing that can turn the buttons on.
	it("retries a refused grades read when the window opens", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		stack.exec(
			`UPDATE grades SET opens_at = NULL, closes_at = NULL
			WHERE id = 'Y9'`,
		)

		try {
			const context = await stack.contextFor("student", subjects.alice)
			const page = await context.newPage()
			await page.goto("/student/")
			await page.getByRole("button", { name: /All courses/ }).click()
			await page
				.getByText(/Enrollment closed/)
				.first()
				.waitFor()

			let refused = 0
			await page.route(
				"**/student/api/grades",
				async (route): Promise<void> => {
					if (refused < 2) {
						refused++
						await route.fulfill({
							status: 503,
							contentType: "application/json",
							body: JSON.stringify({
								error: {
									code: "unavailable",
									message: "The server is busy; try again.",
								},
							}),
						})
					} else {
						await route.continue()
					}
				},
			)

			const adminContext = await stack.contextFor("admin", subjects.admin)
			const admin = await adminContext.newPage()
			const opened = await admin.request.post(
				"/admin/api/grades/Y9/window/open",
			)
			assert.equal(
				opened.status(),
				204,
				`opening the window failed: ${await opened.text()}`,
			)

			await page
				.getByRole("button", { name: /Enroll\b.*\bin Chess/ })
				.waitFor({ timeout: 20_000 })
			assert.equal(
				refused,
				2,
				"the refused grades reads were not retried",
			)
		} finally {
			stack.exec(
				`UPDATE grades SET opens_at = now() - interval '1 hour',
					closes_at = NULL WHERE id = 'Y9'`,
			)
		}
	})

	// Planning fields are staff-only, and every student page answers
	// invalidate_courses by re-reading the courses and its eligibility,
	// the heaviest read there is.
	it("does not send students a planning change, but does a course edit", async (): Promise<void> => {
		assert.ok(harness !== null)
		const stack = harness

		try {
			const context = await stack.contextFor("student", subjects.alice)
			const page = await context.newPage()
			const received: string[] = []
			page.on("websocket", (socket): void => {
				socket.on("framereceived", ({ payload }): void => {
					if (typeof payload === "string") {
						received.push(...payload.split("\n"))
					}
				})
			})
			await page.goto("/student/")
			await page.getByRole("button", { name: /All courses/ }).click()

			async function until(
				what: string,
				done: () => boolean,
			): Promise<void> {
				const deadline = Date.now() + 10_000
				while (!done()) {
					if (Date.now() > deadline) {
						throw new Error(
							`no ${what}; the page got: ${received.join(" | ")}`,
						)
					}
					await new Promise((resolve): void => {
						setTimeout(resolve, 50)
					})
				}
			}

			const adminContext = await stack.contextFor("admin", subjects.admin)
			const admin = await adminContext.newPage()

			// A category renamed to its own name goes to every student and
			// changes nothing. Each client's queue is delivered in order,
			// so once this frame is in, anything sent before it is too.
			async function marker(): Promise<void> {
				const seen = received.filter(
					(m): boolean => m === "invalidate_categories",
				).length
				const renamed = await admin.request.put(
					"/admin/api/categories/SPORT",
					{ data: { name: "Sport" } },
				)
				assert.equal(renamed.status(), 204, await renamed.text())
				await until(
					"invalidate_categories",
					(): boolean =>
						received.filter(
							(m): boolean => m === "invalidate_categories",
						).length > seen,
				)
			}

			await marker()
			const start = received.length

			const planned = await admin.request.put(
				"/admin/api/courses/CH/planning",
				{
					data: {
						keep_for_next_block: true,
						review_status: "Approved",
					},
				},
			)
			assert.equal(planned.status(), 204, await planned.text())
			await marker()
			assert.ok(
				!received.slice(start).includes("invalidate_courses"),
				"a planning change reached a student",
			)

			// The editable fields as the server holds them, so the only
			// change is the description.
			const editable = [
				"id",
				"name",
				"category_id",
				"teacher",
				"teacher_email",
				"support_teachers",
				"location",
				"term",
				"cost",
				"max_students",
				"invite_only",
				"period_ids",
				"allowed_legal_sexes",
				"allowed_grade_ids",
			]
			const courses = (await (
				await admin.request.get("/admin/api/courses")
			).json()) as Array<Record<string, unknown>>
			const chess = courses.find((c): boolean => c["id"] === "CH")
			assert.ok(chess !== undefined)
			const edited = await admin.request.put("/admin/api/courses/CH", {
				data: {
					...Object.fromEntries(
						editable.map((key): [string, unknown] => [
							key,
							chess[key],
						]),
					),
					description: "Rated games",
					accept: [],
				},
			})
			assert.equal(edited.status(), 204, await edited.text())
			await until("invalidate_courses after a course edit", (): boolean =>
				received.slice(start).includes("invalidate_courses"),
			)
		} finally {
			stack.exec(
				`UPDATE courses SET description = '', keep_for_next_block = false,
					review_status = 'Not reviewed' WHERE id = 'CH'`,
			)
		}
	})
})
