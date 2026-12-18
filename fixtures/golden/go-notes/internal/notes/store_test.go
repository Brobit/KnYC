package notes

import (
	"errors"
	"testing"
)

func TestValidateCleansTheInput(t *testing.T) {
	in, err := Input{Title: "  Groceries ", Tags: []string{"Home", "home", " "}}.Validate(100)
	if err != nil {
		t.Fatal(err)
	}
	if in.Title != "Groceries" || len(in.Tags) != 1 || in.Tags[0] != "home" {
		t.Fatalf("got %+v", in)
	}
}

func TestValidateRejectsAMissingOrLongTitle(t *testing.T) {
	var invalid *ValidationError
	if _, err := (Input{Title: " "}).Validate(100); !errors.As(err, &invalid) || invalid.Field != "title" {
		t.Fatalf("want a title error, got %v", err)
	}
	if _, err := (Input{Title: "abcdef"}).Validate(5); err == nil {
		t.Fatal("a title longer than the limit was accepted")
	}
}

func TestCreateThenList(t *testing.T) {
	s := NewMemoryStore()
	s.Create(Input{Title: "a", Tags: []string{"work"}})
	s.Create(Input{Title: "b"})
	if got := s.List(""); len(got) != 2 || got[0].ID != 1 || got[1].ID != 2 {
		t.Fatalf("got %+v", got)
	}
	if got := s.List("WORK"); len(got) != 1 || got[0].Title != "a" {
		t.Fatalf("filtered by tag: got %+v", got)
	}
}

func TestUpdateAndDelete(t *testing.T) {
	s := NewMemoryStore()
	note := s.Create(Input{Title: "a"})
	if _, err := s.Update(note.ID, Input{Title: "b"}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Get(note.ID); got.Title != "b" {
		t.Fatalf("got %+v", got)
	}
	if err := s.Delete(note.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(note.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	if err := s.Delete(note.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleting twice: want ErrNotFound, got %v", err)
	}
}
