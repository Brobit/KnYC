package api

import (
	"net/http"

	"example.com/go-notes/internal/config"
	"example.com/go-notes/internal/notes"
)

// NewServer routes the API to its handlers, behind the recoverer.
func NewServer(store notes.Store, cfg config.Config) http.Handler {
	h := &Handlers{store: store, maxTitle: cfg.MaxTitle}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", h.health)
	mux.HandleFunc("GET /notes", h.list)
	mux.HandleFunc("POST /notes", h.create)
	mux.HandleFunc("GET /notes/{id}", h.get)
	mux.HandleFunc("PUT /notes/{id}", h.update)
	mux.HandleFunc("DELETE /notes/{id}", h.remove)
	return recoverer(mux)
}
