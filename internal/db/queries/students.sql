-- name: GetStudents :many
SELECT id, name, grade_id, legal_sex FROM students ORDER BY id;

-- The administrator's list. The notes are staff only, which is why
-- they are here and not in v_student_status, which students read.
-- name: GetAdminStudents :many
SELECT s.id, s.name, s.grade_id, s.legal_sex,
	(a.student_id IS NOT NULL)::BOOLEAN AS requirements_adjusted,
	COALESCE(a.notes, '')::TEXT AS requirement_notes
FROM students s
LEFT JOIN student_requirement_adjustments a ON a.student_id = s.id
ORDER BY s.id;

-- name: SetRequirementAdjustment :exec
SELECT set_requirement_adjustment($1, $2, $3);

-- name: ApproveRequirementAdjustment :exec
SELECT approve_requirement_adjustment($1, $2);

-- name: GetStudentStatus :many
SELECT * FROM v_student_status ORDER BY student_id;

-- name: GetStudentStatusByID :one
SELECT * FROM v_student_status WHERE student_id = $1;

-- name: GetStudentRequirements :many
SELECT * FROM v_student_requirements ORDER BY student_id, requirement_category_id;

-- name: GetStudentRequirementsByID :many
SELECT * FROM v_student_requirements
WHERE student_id = $1
ORDER BY requirement_category_id;

-- name: UpsertStudents :exec
SELECT upsert_students($1, $2, $3, $4, $5);

-- name: DeleteStudent :execrows
DELETE FROM students WHERE id = $1;
