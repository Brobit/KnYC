// FastAPI (#129, golden repo fastapi-notes): path operations on APIRouters, Pydantic models,
// dependencies with Depends, an app factory. Checked with pytest and TestClient (#128).

import { DATABASE_RULES, DEPLOYMENT_RULES, PYTHON_DATABASE_RULES, PYTHON_SETUP_RULES } from "./shared-rules.ts";
import type { Profile } from "./types.ts";

export const fastapi: Profile = {
  id: "fastapi",
  label: "FastAPI",
  kind: "backend",
  trackRules: [...PYTHON_SETUP_RULES, ...PYTHON_DATABASE_RULES, ...DATABASE_RULES, ...DEPLOYMENT_RULES],
  defaultTrack: "backend",
  buildOrder: [
    "settings and configuration",
    "Pydantic models for requests and responses (with their validators)",
    "errors the services raise",
    "storage (in-memory stores, repositories)",
    "services with the business rules",
    "dependencies that provide them (functions used with Depends)",
    "routers (APIRouter), one feature at a time: each path operation with its status code and response model",
    "the app factory that creates FastAPI() and includes the routers",
    "the module-level app that the server (uvicorn) runs",
  ],
  check: {
    hints: [
      "path operations and the app: requests through FastAPI's TestClient (status codes, JSON bodies); app.dependency_overrides swaps a dependency for one the test builds",
      "Pydantic models: valid input parses into the model, invalid input raises pydantic.ValidationError",
      "stores, services and dependencies: unit tests calling them directly",
    ],
    fallback: "unit-test",
  },
  // The command is the scan's: uvicorn on the module-level app, port from PORT (#127).
  run: { scripts: [], portEnv: "PORT", readyPaths: ["/health", "/docs", "/"], port: 8000 },
  lessonHints: [
    "A path operation is a function decorated with the method and path (@router.get(\"/notes\")); FastAPI reads its parameters to find path, query and body values, and its return value becomes the JSON response.",
    "Pydantic models describe request and response bodies: FastAPI validates the request against them and answers 422 with the details when it doesn't fit; response_model filters what goes out.",
    "Depends declares what a path operation needs (a store, the settings, the current user); FastAPI calls the dependency for each request, and tests swap it with app.dependency_overrides.",
    "An APIRouter groups one feature's path operations with a prefix and tags; the app factory includes each router with app.include_router.",
    "HTTPException(status_code=404, detail=…) ends a request with that status and a JSON {\"detail\": …} body.",
  ],
};
