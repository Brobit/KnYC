// Go's standard library server (#133, golden repo go-notes): handlers on an http.ServeMux with
// method and wildcard patterns (Go 1.22+), middleware that wraps a handler, JSON with
// encoding/json. Checked with go test and net/http/httptest (#132).

import { DATABASE_RULES, DEPLOYMENT_RULES, GO_SETUP_RULES } from "./shared-rules.ts";
import type { Profile } from "./types.ts";

/** What the Go profiles share: the run (`go run .` from the scan, port from PORT) and the rules. */
export const GO_TRACK_RULES = [...GO_SETUP_RULES, ...DATABASE_RULES, ...DEPLOYMENT_RULES];
export const GO_RUN: NonNullable<Profile["run"]> = { scripts: [], portEnv: "PORT", readyPaths: ["/health", "/"], port: 8080 };

export const goNetHttp: Profile = {
  id: "go-net-http",
  label: "Go net/http",
  kind: "backend",
  trackRules: GO_TRACK_RULES,
  defaultTrack: "backend",
  buildOrder: [
    "the settings, read from the environment (a Config struct and the function that fills it)",
    "the domain types and the errors the code returns (sentinel errors, error types)",
    "storage behind an interface (an in-memory store guarded by a mutex), then its methods",
    "JSON helpers that write a status and a body",
    "middleware: functions that take an http.Handler and return one",
    "handlers, one feature at a time: methods on a struct that holds what they need",
    "the server: an http.ServeMux with one pattern per route (\"GET /notes/{id}\") wrapped in the middleware",
    "main: reads the settings, builds the server and listens on the port",
  ],
  check: {
    hints: [
      "handlers and the server: requests through the http.Handler the server builds, with httptest.NewRecorder and httptest.NewRequest (status codes, JSON bodies decoded with encoding/json, headers)",
      "path values ({id}) are only set when the request goes through the ServeMux: test a handler through the server, not by calling the method directly",
      "stores and domain rules: unit tests calling the functions and methods directly, errors compared with errors.Is / errors.As",
      "settings: t.Setenv for environment variables",
    ],
    fallback: "unit-test",
  },
  run: GO_RUN,
  lessonHints: [
    "A handler is anything with ServeHTTP(w, r); http.HandlerFunc turns a plain func(w, r) into one, and methods on a struct (h.list) are handlers that share the struct's fields.",
    "Since Go 1.22 a ServeMux pattern holds the method and wildcards: mux.HandleFunc(\"GET /notes/{id}\", h.get), and r.PathValue(\"id\") reads the wildcard.",
    "Middleware is a function from http.Handler to http.Handler: it does its work, then calls next.ServeHTTP(w, r), or answers itself.",
    "A handler writes the status with w.WriteHeader before the body, and sets headers (Content-Type) before both.",
    "Errors are values: a function returns (result, error), the caller checks err != nil, and errors.Is / errors.As tell which error it is.",
    "main stays small: it reads the settings, builds the server and calls http.ListenAndServe; everything else lives in packages under internal/ that tests can reach.",
  ],
};
