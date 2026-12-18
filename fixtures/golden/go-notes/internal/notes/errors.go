package notes

import "errors"

// ErrNotFound: no note has this id.
var ErrNotFound = errors.New("note not found")

// ValidationError says which field is wrong and why.
type ValidationError struct {
	Field   string
	Problem string
}

func (e *ValidationError) Error() string {
	return e.Field + ": " + e.Problem
}
