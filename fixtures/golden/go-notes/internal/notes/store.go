package notes

import (
	"sort"
	"sync"
	"time"
)

// Store keeps the notes. The API only knows this interface.
type Store interface {
	List(tag string) []Note
	Get(id int) (Note, error)
	Create(in Input) Note
	Update(id int, in Input) (Note, error)
	Delete(id int) error
}

// MemoryStore keeps the notes in memory; it's safe for concurrent requests.
type MemoryStore struct {
	mu     sync.Mutex
	nextID int
	notes  map[int]Note
	now    func() time.Time
}

// NewMemoryStore returns an empty store.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{nextID: 1, notes: map[int]Note{}, now: time.Now}
}

// List returns the notes in creation order, only those with the tag when one is given.
func (s *MemoryStore) List(tag string) []Note {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := []Note{}
	for _, note := range s.notes {
		if tag == "" || note.HasTag(tag) {
			list = append(list, note)
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })
	return list
}

func (s *MemoryStore) Get(id int) (Note, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	note, ok := s.notes[id]
	if !ok {
		return Note{}, ErrNotFound
	}
	return note, nil
}

func (s *MemoryStore) Create(in Input) Note {
	s.mu.Lock()
	defer s.mu.Unlock()
	note := Note{ID: s.nextID, Title: in.Title, Body: in.Body, Tags: in.Tags, CreatedAt: s.now()}
	s.notes[note.ID] = note
	s.nextID++
	return note
}

func (s *MemoryStore) Update(id int, in Input) (Note, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	note, ok := s.notes[id]
	if !ok {
		return Note{}, ErrNotFound
	}
	note.Title, note.Body, note.Tags = in.Title, in.Body, in.Tags
	s.notes[id] = note
	return note, nil
}

func (s *MemoryStore) Delete(id int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.notes[id]; !ok {
		return ErrNotFound
	}
	delete(s.notes, id)
	return nil
}
