// Package notes holds the notes and where they're kept.
package notes

import (
	"slices"
	"strings"
	"time"
)

// Note is a saved note.
type Note struct {
	ID        int       `json:"id"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	Tags      []string  `json:"tags"`
	CreatedAt time.Time `json:"createdAt"`
}

// Input is what a client sends to create or change a note.
type Input struct {
	Title string   `json:"title"`
	Body  string   `json:"body"`
	Tags  []string `json:"tags"`
}

// Validate checks the title and cleans the tags (trimmed, lower-case, no duplicates).
func (in Input) Validate(maxTitle int) (Input, error) {
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return in, &ValidationError{Field: "title", Problem: "is required"}
	}
	if len(in.Title) > maxTitle {
		return in, &ValidationError{Field: "title", Problem: "is too long"}
	}
	tags := make([]string, 0, len(in.Tags))
	for _, tag := range in.Tags {
		tag = strings.ToLower(strings.TrimSpace(tag))
		if tag != "" && !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	in.Tags = tags
	return in, nil
}

// HasTag reports whether the note carries the tag.
func (n Note) HasTag(tag string) bool {
	return slices.Contains(n.Tags, strings.ToLower(tag))
}
