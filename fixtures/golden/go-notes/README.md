# go-notes

A small notes API in Go with the standard library only: `net/http` and its `ServeMux` patterns,
a store behind an interface, JSON handlers and a middleware.

```bash
go run .
go test ./...
```

- `GET /health`
- `GET /notes` (`?tag=<tag>`), `POST /notes` `{"title", "body", "tags"}`
- `GET /notes/{id}`, `PUT /notes/{id}`, `DELETE /notes/{id}`

The port comes from `PORT` (8080 by default), the longest title from `NOTES_MAX_TITLE`.
