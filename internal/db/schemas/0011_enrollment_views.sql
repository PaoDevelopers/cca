-- Enrollment read models.
--
-- Read models embed the display names they reference, so a response is
-- self-sufficient: a client showing an enrollment does not have to
-- hold the student and course tables to put a name on it.
--
-- The cost of that is a hand-maintained invalidation graph, and it is
-- paid rather than avoided: renaming a student changes what v_enrollments
-- says, and thirty-five Broadcast(WSMessage("invalidate_...")) calls
-- across internal/web are what say so. Whoever adds a view or a
-- handler adds an edge, and nothing checks that they did.
--
-- This comment used to claim the events layer derived those edges from
-- the database's own dependency tracking. It does not, and never did:
-- pg_depend appears nowhere in this repository, there are no triggers
-- and no LISTEN/NOTIFY. Deriving them was a proposal in
-- docs/review-2026-08-10.md and is still one. A maintainer who trusted
-- the sentence would add a view and ship a permanently stale display.

CREATE VIEW v_enrollments AS
SELECT
	e.student_id,
	s.name AS student_name,
	s.grade_id,
	e.course_id,
	c.name AS course_name,
	e.student_droppable,
	e.policy
FROM enrollments e
JOIN students s ON s.id = e.student_id
JOIN courses c ON c.id = e.course_id;

-- Requirement satisfaction,
-- one row per student x requirement group of their grade.
--
-- satisfied_periods counts the periods of the student's enrollments
-- in courses whose category is in the requirement's member set,
-- whatever the enrollment's policy label or lock:
-- occupancy is occupancy,
-- so an administrator's placement satisfies requirements
-- exactly like an own pick.
-- Unscheduled courses contribute no periods.
--
-- Advisory: reported to students and administrators,
-- never enforced as a transition rule.
--
-- Counted in one aggregate over enrollments and joined on, not in a
-- lateral per (student, group). The lateral let the planner drive
-- each of those loops from the group's categories through every
-- course and period in them before probing the student's
-- enrollments, and it chose that whenever its picture of enrollments
-- was stale — which is the first minutes of every window, when the
-- table grows from empty faster than autoanalyze follows. The full
-- listing, which an administrator's Students page refetches on every
-- enrollment change, then took about 900 ms against 1500 students
-- and was most of the database's time under load. The aggregate's
-- plan does not depend on those estimates, and a student_id
-- predicate still reaches inside it through the join.
--
-- It counts by category and only then meets the groups, so that an
-- enrollment is matched with the groups of its student's own grade.
-- Joined to the groups inside, every enrollment was counted towards
-- every grade's, and all but one grade's share was thrown away.
CREATE VIEW v_student_requirements AS
SELECT
	s.id AS student_id,
	s.grade_id,
	rg.id AS requirement_category_id,
	rg.min_period_count,
	COALESCE(sum(used.periods), 0)::BIGINT AS satisfied_periods,
	COALESCE(sum(used.periods), 0) >= rg.min_period_count AS met
FROM students s
JOIN grade_requirement_groups rg ON rg.grade_id = s.grade_id
LEFT JOIN grade_requirement_group_categories m
	ON m.requirement_category_id = rg.id
LEFT JOIN (
	SELECT e.student_id, c.category_id, count(*) AS periods
	FROM enrollments e
	JOIN courses c ON c.id = e.course_id
	JOIN course_periods cp ON cp.course_id = e.course_id
	GROUP BY e.student_id, c.category_id
) used ON used.student_id = s.id AND used.category_id = m.category_id
GROUP BY s.id, rg.id;

-- Where each student stands, one row per student.
--
-- budgeted_periods_used is the total periods of the student's
-- enrollments; a course meeting twice a week counts 2, and a course
-- with no periods yet charges 0.
--
-- distinct_categories_used counts distinct categories
-- over the student's enrollments in scheduled courses only
-- (courses with at least one period):
-- an unscheduled course occupies no time
-- and therefore satisfies nothing.
--
-- requirement_status is the one verdict on the student's requirements:
-- every requirement group met and the category spread reached, unless
-- staff have adjusted the student, whose standing is then the sign-off
-- alone. An adjustment nobody has signed off reads as Verify whether
-- the sign-off was withdrawn or never given: either way it is waiting
-- for staff.
--
-- All are advisory reads;
-- enforcement of the budget belongs to the write layer.
--
-- Both halves are folded in one aggregate each and joined on, for the
-- reason v_student_requirements gives. Joining course_periods is what
-- leaves unscheduled courses out of both counts.
CREATE VIEW v_student_status AS
SELECT
	s.id AS student_id,
	s.name AS student_name,
	s.grade_id,
	COALESCE(used.periods, 0)::BIGINT AS budgeted_periods_used,
	g.max_budgeted_periods,
	COALESCE(used.categories, 0)::BIGINT AS distinct_categories_used,
	g.min_distinct_categories,
	(CASE
		WHEN a.manual_ok THEN 'Manual OK'
		WHEN a.student_id IS NOT NULL THEN 'Verify'
		WHEN COALESCE(used.categories, 0) >= g.min_distinct_categories
			AND COALESCE(r.met, TRUE) THEN 'OK'
		ELSE 'Unsatisfied'
	END)::requirement_status AS requirement_status
FROM students s
JOIN grades g ON g.id = s.grade_id
LEFT JOIN (
	SELECT e.student_id, count(*) AS periods,
		count(DISTINCT c.category_id) AS categories
	FROM enrollments e
	JOIN courses c ON c.id = e.course_id
	JOIN course_periods cp ON cp.course_id = e.course_id
	GROUP BY e.student_id
) used ON used.student_id = s.id
LEFT JOIN (
	SELECT student_id, bool_and(met) AS met
	FROM v_student_requirements
	GROUP BY student_id
) r ON r.student_id = s.id
LEFT JOIN student_requirement_adjustments a ON a.student_id = s.id;

-- The PowerSchool hand-off: one row per (student, course, period)
-- occupancy cell, flat and denormalised because the receiving end
-- is a spreadsheet.
--
-- The join to course_periods is outer:
-- a course still being scheduled meets in no period,
-- and hiding its enrollees would under-report the roster.
-- Such a row carries a NULL period_id.
--
-- period_sort_order is exposed only so a reader can order by it:
-- an ORDER BY inside a view is not carried through an outer query,
-- so the ordering has to be stated where the rows are selected.
CREATE VIEW v_export_enrollments AS
SELECT
	s.id AS student_id,
	s.name AS student_name,
	s.grade_id,
	s.legal_sex,
	c.id AS course_id,
	c.name AS course_name,
	c.term,
	cp.period_id,
	p.sort_order AS period_sort_order,
	e.student_droppable,
	e.policy
FROM enrollments e
JOIN students s ON s.id = e.student_id
JOIN courses c ON c.id = e.course_id
LEFT JOIN course_periods cp ON cp.course_id = c.id
LEFT JOIN periods p ON p.id = cp.period_id;
