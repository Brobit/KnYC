// Django (#130, golden repo django-library on SQLite): apps with their models, migrations, views,
// urls and admin; a project package with the settings and the root urls. One framework for two
// tracks: the models and migrations are the database track (like Prisma's schema and migrations),
// the rest is the backend. Checked with pytest and pytest-django (#128).

import { DATABASE_RULES, DEPLOYMENT_RULES, PYTHON_SETUP_RULES } from "./shared-rules.ts";
import type { Profile } from "./types.ts";

export const django: Profile = {
  id: "django",
  label: "Django",
  kind: "backend",
  trackRules: [
    ...PYTHON_SETUP_RULES,
    { glob: "**/models.py", track: "database" },
    { glob: "**/models/**", track: "database" },
    ...DATABASE_RULES,
    ...DEPLOYMENT_RULES,
  ],
  defaultTrack: "backend",
  buildOrder: [
    "manage.py and the project package: settings (installed apps, the database, middleware), the root urls, wsgi and asgi",
    "each app's AppConfig",
    "services with the business rules, and the errors they raise",
    "views, one feature at a time: each view with the methods it accepts and what it answers",
    "the app's urls that map paths to those views, included by the root urls",
    "the admin registrations",
  ],
  check: {
    hints: [
      "views: requests through pytest-django's `client` fixture (status codes, `response.json()`), with `pytestmark = pytest.mark.django_db` so the test gets a database",
      "services: unit tests that create the rows they need with the ORM, under `@pytest.mark.django_db`; the `settings` fixture changes a setting for one test",
      "never call django.setup() or set DJANGO_SETTINGS_MODULE: pytest-django reads the settings module from the project's pytest configuration and builds a fresh test database by running the migrations",
    ],
    fallback: "unit-test",
  },
  // The command is the scan's: `manage.py migrate`, then `runserver` on PORT (#127, #130).
  run: { scripts: [], portEnv: "PORT", readyPaths: ["/health", "/"], port: 8000 },
  lessonHints: [
    "A Django project is a settings package plus apps: INSTALLED_APPS lists the apps whose models, admin and migrations Django loads.",
    "A view is a function that takes the request and returns a response (JsonResponse for an API); decorators like require_POST answer 405 to other methods, and csrf_exempt lets clients without a CSRF token post.",
    "urls.py maps paths to views with path(\"books/<int:book_id>/\", views.book_detail); the root urls include each app's urls with include().",
    "get_object_or_404 fetches a row or answers 404; transaction.atomic makes a function's queries all happen or none.",
    "The admin site builds pages to manage the models registered with @admin.register.",
  ],
  tracks: {
    database: {
      kind: "database",
      defaultTrack: "database",
      buildOrder: [
        "the models with no foreign key",
        "the models that point to them with a ForeignKey",
        "the migration that creates those tables (`python manage.py makemigrations` wrote it)",
        "each later model change with the migration that makes it, in order",
      ],
      check: {
        hints: [
          "models and migrations: a test under `@pytest.mark.django_db` (pytest-django builds the test database by running the migrations) that creates rows with the ORM and reads them back, through the foreign keys too",
          "a migration's tables and columns: `connection.introspection.table_names()` and `get_table_description(cursor, table)` from `django.db.connection`",
          "model methods and properties (`__str__`, computed properties, Meta ordering): unit tests on rows the test creates",
          "never call django.setup() or set DJANGO_SETTINGS_MODULE: pytest-django reads the settings module from the project's pytest configuration",
        ],
        fallback: "unit-test",
      },
      lessonHints: [
        "A model is a class that subclasses models.Model: each field is a column, ForeignKey links a row to another table's row, and Meta holds options like the default ordering.",
        "Django names a model's table <app>_<model> (catalog_book) and adds an id primary key.",
        "A migration is the change to the tables, written by `python manage.py makemigrations` from the models; it depends on the previous one, and `python manage.py migrate` applies those not applied yet.",
        "related_name names the way back: book.loans lists a book's loans when Loan has ForeignKey(Book, related_name=\"loans\").",
      ],
    },
  },
};
