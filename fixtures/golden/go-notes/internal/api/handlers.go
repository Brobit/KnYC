package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"example.com/go-notes/internal/notes"
)

// Handlers answer the notes routes from a store.
type Handlers struct {
	store    notes.Store
	maxTitle int
}

func (h *Handlers) list(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.store.List(r.URL.Query().Get("tag")))
}

func (h *Handlers) get(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	note, err := h.store.Get(id)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (h *Handlers) create(w http.ResponseWriter, r *http.Request) {
	in, ok := h.input(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusCreated, h.store.Create(in))
}

func (h *Handlers) update(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	in, ok := h.input(w, r)
	if !ok {
		return
	}
	note, err := h.store.Update(id, in)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (h *Handlers) remove(w http.ResponseWriter, r *http.Request) {
	id, ok := noteID(w, r)
	if !ok {
		return
	}
	if err := h.store.Delete(id); err != nil {
		h.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// input decodes and validates the request body; on failure it has already answered.
func (h *Handlers) input(w http.ResponseWriter, r *http.Request) (notes.Input, bool) {
	var in notes.Input
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeError(w, http.StatusBadRequest, "the body must be a JSON note")
		return in, false
	}
	in, err := in.Validate(h.maxTitle)
	if err != nil {
		h.fail(w, err)
		return in, false
	}
	return in, true
}

// fail answers an error from the store or the validation with its status.
func (h *Handlers) fail(w http.ResponseWriter, err error) {
	var invalid *notes.ValidationError
	switch {
	case errors.Is(err, notes.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.As(err, &invalid):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "internal error")
	}
}

func noteID(w http.ResponseWriter, r *http.Request) (int, bool) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "the id must be a number")
		return 0, false
	}
	return id, true
}
