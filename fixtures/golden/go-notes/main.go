// Command go-notes serves the notes API.
package main

import (
	"log"
	"net/http"

	"example.com/go-notes/internal/api"
	"example.com/go-notes/internal/config"
	"example.com/go-notes/internal/notes"
)

func main() {
	cfg := config.FromEnv()
	server := api.NewServer(notes.NewMemoryStore(), cfg)
	log.Printf("go-notes listening on %s", cfg.Addr())
	log.Fatal(http.ListenAndServe(cfg.Addr(), server))
}
