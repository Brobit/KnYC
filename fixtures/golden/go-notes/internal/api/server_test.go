package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"example.com/go-notes/internal/config"
	"example.com/go-notes/internal/notes"
)

func send(t *testing.T, server http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	return response
}

func newServer() http.Handler {
	return NewServer(notes.NewMemoryStore(), config.Config{MaxTitle: 20})
}

func TestHealth(t *testing.T) {
	response := send(t, newServer(), "GET", "/health", "")
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"ok"`) {
		t.Fatalf("got %d %s", response.Code, response.Body)
	}
}

func TestCreateThenGet(t *testing.T) {
	server := newServer()
	created := send(t, server, "POST", "/notes", `{"title":"Read","tags":["Books"]}`)
	if created.Code != http.StatusCreated {
		t.Fatalf("create: got %d %s", created.Code, created.Body)
	}
	var note notes.Note
	if err := json.Unmarshal(created.Body.Bytes(), &note); err != nil {
		t.Fatal(err)
	}
	if note.ID != 1 || note.Tags[0] != "books" {
		t.Fatalf("got %+v", note)
	}
	if got := send(t, server, "GET", "/notes/1", ""); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `"Read"`) {
		t.Fatalf("get: got %d %s", got.Code, got.Body)
	}
}

func TestListFiltersByTag(t *testing.T) {
	server := newServer()
	send(t, server, "POST", "/notes", `{"title":"a","tags":["x"]}`)
	send(t, server, "POST", "/notes", `{"title":"b"}`)
	var list []notes.Note
	_ = json.Unmarshal(send(t, server, "GET", "/notes?tag=x", "").Body.Bytes(), &list)
	if len(list) != 1 || list[0].Title != "a" {
		t.Fatalf("got %+v", list)
	}
}

func TestErrorsAnswerWithTheirStatus(t *testing.T) {
	server := newServer()
	cases := []struct {
		method, path, body string
		want               int
	}{
		{"GET", "/notes/9", "", http.StatusNotFound},
		{"GET", "/notes/abc", "", http.StatusBadRequest},
		{"POST", "/notes", `{"title":""}`, http.StatusBadRequest},
		{"POST", "/notes", `not json`, http.StatusBadRequest},
		{"POST", "/notes", `{"title":"a title that is far too long"}`, http.StatusBadRequest},
		{"DELETE", "/notes/9", "", http.StatusNotFound},
	}
	for _, c := range cases {
		if got := send(t, server, c.method, c.path, c.body); got.Code != c.want {
			t.Errorf("%s %s: got %d, want %d", c.method, c.path, got.Code, c.want)
		}
	}
}

func TestUpdateThenDelete(t *testing.T) {
	server := newServer()
	send(t, server, "POST", "/notes", `{"title":"a"}`)
	if got := send(t, server, "PUT", "/notes/1", `{"title":"b"}`); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `"b"`) {
		t.Fatalf("update: got %d %s", got.Code, got.Body)
	}
	if got := send(t, server, "DELETE", "/notes/1", ""); got.Code != http.StatusNoContent {
		t.Fatalf("delete: got %d", got.Code)
	}
}

func TestAPanicAnswers500(t *testing.T) {
	server := recoverer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") }))
	if got := send(t, server, "GET", "/", ""); got.Code != http.StatusInternalServerError {
		t.Fatalf("got %d", got.Code)
	}
}
