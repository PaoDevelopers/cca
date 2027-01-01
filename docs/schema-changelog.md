# Schema changelog

Every change to `internal/db/schemas/` moves `db.SchemaFingerprint`.
This file records which of those changes also moved
`db.ExpectedSchemaVersion`, and what an administrator has to run
against a live database, since there are no automatic migrations.

## Requirements adjustments and support teachers

Fingerprint `853b4416…166f`. **Schema version 4 → 5.**

New table `student_requirement_adjustments`: students held to something
other than their grade's requirements, with notes for staff and a manual
OK. `v_student_status` gains `requirement_status` (`OK`, `Unsatisfied`,
`Manual OK`, `Verify`), which replaces the verdict the server and the
student page each used to work out for themselves. `self_enroll`,
`self_drop` and `self_swap` withdraw a manual OK, and clearing the
enrollments section withdraws all of them.

New table `course_support_teachers`: any number of teachers beside a
course's lead, each with an e-mail address and optionally a name.
`v_courses` gains `support_teachers`, and `create_course` and
`update_course` a parameter for it. The course spreadsheet has a new last
column, `support_teachers`, written `Name <address>; Name <address>`;
files without it still load and leave the stored support teachers alone.

`v_student_requirements` is rewritten for speed and returns what it did.

Nobody is adjusted and no course has support teachers after the upgrade,
so everything reads as it did before.

The version moves because this binary reads the new tables and columns.
Stop `cca`, apply the upgrade in one transaction, and start the new
binary:

```sh
{ sed -n -e '/^CREATE TYPE requirement_status/,/;$/p' \
	-e '/^CREATE DOMAIN email_address/,$p' \
	internal/db/schemas/0002_types.sql
  sed -n '/^CREATE TABLE student_requirement_adjustments/,$p' \
	internal/db/schemas/0006_students.sql
  sed -n '/^CREATE TABLE course_support_teachers/,$p' \
	internal/db/schemas/0007_courses.sql
  echo 'DROP VIEW v_student_status, v_student_requirements;'
  echo 'DROP FUNCTION create_course, update_course;'
  sed -n '/^CREATE VIEW v_courses AS/,/;$/p' \
	internal/db/schemas/0010_course_views.sql |
	sed 's/^CREATE VIEW /CREATE OR REPLACE VIEW /'
  sed -n '/^CREATE VIEW v_student_requirements AS/,/^LEFT JOIN student_requirement_adjustments/p' \
	internal/db/schemas/0011_enrollment_views.sql
  sed 's/^CREATE FUNCTION /CREATE OR REPLACE FUNCTION /' \
	internal/db/schemas/0013_enrollment_writes.sql \
	internal/db/schemas/0015_course_writes.sql \
	internal/db/schemas/0018_requirement_writes.sql
  echo 'UPDATE schema_version SET version = 5 WHERE singleton;'
} | psql -v ON_ERROR_STOP=1 -1 cca
```

## Enrollment policy labels and capacity raising

Fingerprint `4d42b9eb…5f63`. **Schema version 3 → 4.**

Drops `counts_toward_budget` from `enrollments` and
`pending_enrollments`, and labels each row with the `enrollment_policy`
enum (`Pre-coded`, `Own pick`, `Admin added`). Every enrollment now
charges the student's period budget and counts toward requirements;
policy labels are hidden from students. `student_droppable` stays, so a
placement students could not drop before the upgrade is still locked
after it. `place_enrollments` gains an optional
`p_raise_capacity_students` array to raise a capped course's capacity to
fit kept enrollments inside the same transaction, and
`set_enrollment_policy` drops `p_accept` because neither the label nor
the lock is any rule's input.

Enrollments that were exempt from the budget start charging it, which
can put a student over their grade's cap. Nothing is removed, but such a
student cannot add a course, or swap one for another of the same length,
until they are back under it. List them first, while the old schema is
still in place:

```sh
psql cca <<'SQL'
SELECT s.id, s.grade_id,
	count(*) FILTER (WHERE e.counts_toward_budget) AS charged_now,
	count(*) AS charged_after,
	g.max_budgeted_periods
FROM enrollments e
JOIN students s ON s.id = e.student_id
JOIN grades g ON g.id = s.grade_id
JOIN course_periods cp ON cp.course_id = e.course_id
GROUP BY s.id, s.grade_id, g.max_budgeted_periods
HAVING count(*) > g.max_budgeted_periods
	AND count(*) FILTER (WHERE NOT e.counts_toward_budget) > 0
ORDER BY s.grade_id, s.id;
SQL
```

The version moves because `counts_toward_budget` and the old function
signatures are gone. Stop `cca`, apply the upgrade in one
transaction, and start the new binary:

```sh
{ cat <<'SQL'
CREATE TYPE enrollment_policy AS ENUM ('Pre-coded', 'Own pick', 'Admin added');
DROP VIEW v_export_enrollments;
DROP VIEW v_enrollments;
DROP VIEW v_student_status;
DROP VIEW v_student_requirements;
DROP FUNCTION set_enrollment_policy(entity_id, TEXT[], BOOLEAN, BOOLEAN, TEXT[]);
DROP FUNCTION place_enrollments(entity_id, TEXT[], BOOLEAN, BOOLEAN, TEXT[]);
DROP FUNCTION student_budget_violation(localpart, TEXT[]);
DROP FUNCTION student_enrollment_violations(localpart, TEXT[], TEXT[]);
DROP FUNCTION course_enrollee_violations(entity_id, TEXT[], TEXT[]);
DROP FUNCTION unaccepted_violations(localpart, entity_id, BOOLEAN, TEXT[], TEXT[]);
DROP FUNCTION student_course_violations(localpart, BOOLEAN);
DROP FUNCTION enrollment_violations(localpart, entity_id, BOOLEAN, TEXT[]);
ALTER TABLE enrollments ADD COLUMN policy enrollment_policy;
UPDATE enrollments SET policy = CASE
	WHEN student_droppable AND counts_toward_budget THEN 'Own pick'::enrollment_policy
	ELSE 'Admin added'::enrollment_policy
END;
ALTER TABLE enrollments ALTER COLUMN policy SET NOT NULL;
ALTER TABLE enrollments DROP COLUMN counts_toward_budget;
ALTER TABLE enrollments ALTER COLUMN student_droppable SET DEFAULT TRUE;
ALTER TABLE pending_enrollments ADD COLUMN policy enrollment_policy NOT NULL DEFAULT 'Pre-coded';
ALTER TABLE pending_enrollments ALTER COLUMN policy DROP DEFAULT;
ALTER TABLE pending_enrollments DROP COLUMN counts_toward_budget;
SQL
  cat internal/db/schemas/0011_enrollment_views.sql
  cat internal/db/schemas/0012_enrollment_violations.sql
  sed 's/^CREATE FUNCTION /CREATE OR REPLACE FUNCTION /' internal/db/schemas/0013_enrollment_writes.sql
  echo 'UPDATE schema_version SET version = 4 WHERE singleton;'
} | psql -v ON_ERROR_STOP=1 -1 cca
```

## Staff course planning

Fingerprint `4f0316b0…b689`. **Schema version 2 → 3.**

New columns `courses.keep_for_next_block` and `courses.review_status`,
the second of the new enum `review_status`: staff planning for the next
block, shown on the administrator's course list and never to students.
Existing courses start with Keep cleared and Status set to Not
reviewed. Course spreadsheet imports preserve both fields.

The version moves because this binary reads the columns and an older
schema does not have them. Each binary refuses the other's version, so
stop cca, apply this, and start the new binary. Columns cannot be cut
out of a `CREATE TABLE`, so the statements are written out here:

```sh
psql -v ON_ERROR_STOP=1 -1 cca <<'SQL'
CREATE TYPE review_status AS ENUM
	('Not reviewed', 'Pending', 'Approved', 'Declined');
ALTER TABLE courses ADD COLUMN
	keep_for_next_block BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE courses ADD COLUMN
	review_status review_status NOT NULL DEFAULT 'Not reviewed';
UPDATE schema_version SET version = 3 WHERE singleton;
SQL
```

## Window openness read from the clock

Fingerprint `e4317bca…ad5d`. Schema version unchanged (2).

`v_grades.is_open` now compares the window bounds with
`clock_timestamp()` instead of `now()`. `self_enroll`, `self_swap` and
`self_drop` re-check the window after waiting for row locks, and `now()`
is when their transaction began, so a click that queued before the
window closed and got its locks after the close still went through. It
is now refused. Columns are unchanged.

Either binary works with either definition, so this can be applied
before or after deploying. Apply it while no enrollment window is
open. Replacing the view waits for every running query that reads it,
including student writes queued on a course lock, and every new read
of `v_grades` waits behind the replacement. The `lock_timeout` makes it
give up instead of stalling the site:

```sh
sed -n '/^CREATE VIEW v_grades AS/,/^FROM grades;/p' \
	internal/db/schemas/0009_grade_views.sql |
	sed 's/^CREATE VIEW/CREATE OR REPLACE VIEW/' |
	PGOPTIONS='-c lock_timeout=3s' psql -v ON_ERROR_STOP=1 -1 cca
```

## Import rows decided later

Fingerprint `b0d4ded5…3b38`. **Schema version 1 → 2.**

New table `pending_enrollments`: rows of an enrollment import left
undecided, or a whole import closed without uploading, waiting as a
draft named after the uploaded file, in the file's row order. An upload writes them in the same
transaction as its placements, and clears any pending row it names.
Clearing the enrollments section clears them too.

The version moves because this binary reads the table and an older
schema does not have it. Each binary refuses the other's version, so
stop cca, apply this, and start the new binary:

```sh
{ sed -n '/^-- Rows of an enrollment import that an administrator chose/,$p' \
	internal/db/schemas/0008_enrollments.sql
  echo 'UPDATE schema_version SET version = 2 WHERE singleton;'
} | psql -v ON_ERROR_STOP=1 -1 cca
```

## Violation payload built in plpgsql

Fingerprint `19d07a7a…3d4a`. Schema version unchanged (1).

`unaccepted_violations` is now `LANGUAGE plpgsql` with the same
signature and body. As a `sql` function it was re-planned on every call
from `judge_self_enrollment` and the admin writes, and planning was
about 90% of its cost: `judge_self_enrollment` drops from 0.60 ms to
0.06 ms per call, and every student write runs it twice. Results are
unchanged.

Either binary works with either definition, so this can be applied
before or after deploying, without downtime:

```sh
sed -n '/^CREATE FUNCTION unaccepted_violations(/,/^\$\$;/p' \
	internal/db/schemas/0013_enrollment_writes.sql |
	sed 's/^CREATE FUNCTION/CREATE OR REPLACE FUNCTION/' |
	psql -v ON_ERROR_STOP=1 -1 cca
```

## Requirement satisfaction counted in one aggregate

Fingerprint `322ca959…dee1`. Schema version unchanged (1).

`v_student_requirements`, behind `GET /admin/api/students/status` and
the requirements in `GET /student/api/user_info`, now counts satisfied
periods in one aggregate over enrollments instead of a lateral per
(student, requirement group). Under a load test of 600 students the
old plan took about 900 ms per administrator refresh whenever the
enrollments statistics were stale, which is the start of every window,
and was about 70% of the database's time; the same run now uses about
a third of the database CPU. Columns and rows are unchanged.

Either binary works with either definition, so this can be applied
before or after deploying, without downtime:

```sh
sed -n '/^CREATE VIEW v_student_requirements AS/,/^) sat ON/p' \
	internal/db/schemas/0011_enrollment_views.sql |
	sed 's/^CREATE VIEW/CREATE OR REPLACE VIEW/' |
	psql -v ON_ERROR_STOP=1 -1 cca
```

## Student refusals judged before the locks

Fingerprint `1947457a…1d52`. Schema version unchanged (1).

`self_enroll` and `self_swap` now run their checks once without locks
before taking them, through the new `judge_self_enrollment`, so a
student refused (a full course, mostly) is turned away at once instead
of queuing behind everyone else on that course's row lock. The checks
run again inside the locks, as before, and that pass decides.
Signatures, error codes and their order are unchanged.

Either binary works with either definition, so this can be applied
before or after deploying, without downtime:

```sh
sed -n "/^-- The student path's judgement/,/^-- An administrator places a set/p" \
	internal/db/schemas/0013_enrollment_writes.sql |
	sed 's/^CREATE FUNCTION/CREATE OR REPLACE FUNCTION/' |
	psql -v ON_ERROR_STOP=1 -1 cca
```

## Catalogue eligibility judged set-wise

Fingerprint `1cd95b6a…f714`. Schema version unchanged (1).

`student_course_violations`, behind `GET /student/api/eligibility`, now
evaluates each rule once over all candidate courses instead of calling
`enrollment_violations` once per course. Its signature and results are
unchanged; on the 180-course fake dataset it runs about 11 times
faster under 16 concurrent clients. `enrollment_violations`, which the
writes use, is untouched.

Either binary works with either definition, so this can be applied
before or after deploying, without downtime, and undone by re-running
the old definition:

```sh
sed -n '/^CREATE FUNCTION student_course_violations(/,$p' \
	internal/db/schemas/0012_enrollment_violations.sql |
	sed 's/^CREATE FUNCTION/CREATE OR REPLACE FUNCTION/' |
	psql -v ON_ERROR_STOP=1 -1 cca
```
