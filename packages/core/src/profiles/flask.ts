// Flask (#131, golden repo flask-links): an app factory, blueprints, a session per request, error
// handlers. Its database code is SQLAlchemy's profile when the project uses it. Checked with
// pytest and Flask's test client (#128).

import { DATABASE_RULES, DEPLOYMENT_RULES, PYTHON_DATABASE_RULES, PYTHON_SETUP_RULES } from "./shared-rules.ts";
import type { Profile } from "./types.ts";

export const flask: Profile = {
  id: "flask",
  label: "Flask",
  kind: "backend",
  trackRules: [...PYTHON_SETUP_RULES, ...PYTHON_DATABASE_RULES, ...DATABASE_RULES, ...DEPLOYMENT_RULES],
  defaultTrack: "backend",
  buildOrder: [
    "the settings (a Config class read from the environment)",
    "errors the services raise, with the status each one answers",
    "services with the business rules",
    "what a request needs (the database session of the current request, kept on `g` and closed at teardown)",
    "blueprints, one feature at a time: each route with its methods and what it answers",
    "the app factory (create_app) that loads the settings, registers the error handlers and the blueprints",
    "the module-level app that the server runs (wsgi.py)",
  ],
  check: {
    hints: [
      "routes and the app: requests through the test client of an app the factory creates for the test (`create_app({...}).test_client()`): status codes, `response.get_json()`, redirect `Location` headers",
      "settings the test needs (a database URL, TESTING) go to the factory, not to environment variables",
      "services and errors: unit tests calling them directly",
    ],
    fallback: "unit-test",
  },
  // The command is the scan's: the app's own server on PORT, after `alembic upgrade head` (#127, #131).
  run: { scripts: [], portEnv: "PORT", readyPaths: ["/health", "/"], port: 8000 },
  lessonHints: [
    "A route is a function decorated with its path and method (@bp.get(\"/<slug>\")); its return value becomes the response: a dict becomes JSON, a (body, status) tuple sets the status, redirect() answers 302.",
    "A Blueprint groups one feature's routes with a url_prefix; the app factory registers each blueprint on the app.",
    "The app factory (create_app) builds a new app each time it's called: the server calls it once, each test calls it with its own settings.",
    "`g` holds what one request needs (its database session); teardown_appcontext runs at the end of every request to close it.",
    "@app.errorhandler(LinkError) turns an exception raised anywhere in a request into a response, so routes don't repeat the same try/except.",
  ],
};
