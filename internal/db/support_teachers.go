package db

import (
	"database/sql/driver"
	"encoding/json/v2"
	"fmt"
)

// SupportTeacher is one element of the support_teachers domain. Name is
// "" when only an address is known.
type SupportTeacher struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// SupportTeachers is a course's support teachers in the order staff
// listed them. Never nil when read, so it marshals as [].
type SupportTeachers []SupportTeacher

// Value writes the list as the domain's JSON. pgx knows how to read a
// domain over JSONB, which it is told of as JSONB, but not how to write
// one, which it is told of by an OID it has never seen.
func (t SupportTeachers) Value() (driver.Value, error) {
	payload, err := json.Marshal(t)
	if err != nil {
		return nil, fmt.Errorf("encode support teachers: %w", err)
	}

	return string(payload), nil
}
