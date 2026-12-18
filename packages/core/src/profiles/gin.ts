// Gin (#133, golden repo gin-shop): a gin.Engine with route groups, handlers taking a
// *gin.Context, binding and validation tags, middleware with c.Next(). Checked with go test
// and net/http/httptest against the engine (#132).

import { GO_RUN, GO_TRACK_RULES } from "./go-net-http.ts";
import type { Profile } from "./types.ts";

export const gin: Profile = {
  id: "gin",
  label: "Gin",
  kind: "backend",
  trackRules: GO_TRACK_RULES,
  defaultTrack: "backend",
  buildOrder: [
    "the settings, read from the environment",
    "the domain types with their JSON and binding tags, and the errors the code returns",
    "storage behind an interface, then its methods",
    "services with the business rules",
    "middleware: gin.HandlerFunc that work before and after c.Next()",
    "handlers, one feature at a time: methods taking a *gin.Context",
    "the router: a gin.Engine with its middleware and route groups (api := r.Group(\"/api\"))",
    "main: reads the settings, builds the router and runs it on the port",
  ],
  check: {
    hints: [
      "handlers and the router: requests through the engine the router function builds (it is an http.Handler), with httptest.NewRecorder and httptest.NewRequest; set gin.SetMode(gin.TestMode) first",
      "binding: send bodies that break the binding tags (a missing required field) and expect 400",
      "path parameters (:id) are only set when the request goes through the engine: test handlers through the router",
      "stores and services: unit tests calling them directly, errors compared with errors.Is",
    ],
    fallback: "unit-test",
  },
  run: GO_RUN,
  lessonHints: [
    "A Gin handler is a func(c *gin.Context): c.Param(\"id\") reads a path parameter, c.Query a query string, and c.JSON(status, body) answers.",
    "c.ShouldBindJSON(&input) decodes the body and checks its `binding:\"required\"` tags; it returns an error the handler turns into a 400.",
    "Route groups share a prefix and middleware: api := r.Group(\"/api\"); api.GET(\"/products\", h.list).",
    "Middleware is a gin.HandlerFunc too: code before c.Next() runs on the way in, code after it on the way out; c.AbortWithStatusJSON stops the chain.",
    "gin.New() starts with no middleware; gin.Default() adds the logger and the recovery from panics.",
    "The engine is an http.Handler: tests send requests to it with httptest without opening a port, and main only calls r.Run(addr).",
  ],
};
