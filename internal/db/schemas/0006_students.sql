-- Students authenticate via OpenID Connect;
-- sessions are stateless signed cookies,
-- so no session state is stored.
-- Administrators are a config-file allowlist over the same OIDC,
-- and have no table at all.
CREATE TABLE students (
	-- See the localpart domain.
	id localpart PRIMARY KEY,
	name trimmed_text NOT NULL,
	grade_id entity_id NOT NULL REFERENCES grades(id)
		ON UPDATE CASCADE ON DELETE RESTRICT,
	legal_sex legal_sex NOT NULL
);

-- Also the read predicate of set_max_budgeted_periods,
-- which locks and re-judges a grade's students.
CREATE INDEX students_grade_id_idx ON students (grade_id);

-- Students held to something other than their grade's requirements.
-- A row existing is the tick box; clearing the box deletes it,
-- notes and sign-off included.
CREATE TABLE student_requirement_adjustments (
	student_id localpart PRIMARY KEY REFERENCES students(id)
		ON UPDATE CASCADE ON DELETE CASCADE,
	-- What is required of the student and why. Multi-line prose; ''
	-- means none. Staff only: it can hold medical or family reasons,
	-- so no read a student can reach selects it.
	notes TEXT NOT NULL,
	-- Staff have looked at the student's activities and agreed they are
	-- enough. It is about the activities they had at the time, so
	-- self_enroll, self_drop and self_swap withdraw it.
	manual_ok BOOLEAN NOT NULL DEFAULT FALSE
);
