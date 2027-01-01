package db

// SupportTeacher is one element of v_courses.support_teachers, and of
// the JSONB that create_course and update_course take. Name is "" when
// only an address is known.
type SupportTeacher struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// SupportTeachers is a course's support teachers in the order staff
// listed them. Never nil when read, so it marshals as [].
type SupportTeachers []SupportTeacher
