# Golden repos

Purpose-built sample projects used as the regression suite of the KnYC pipeline (design 06, M1).
Every change to the analysis pipeline is re-run on them and measured (issue #15).

| Project | Size | Tests | What it exercises |
|---|---|---|---|
| [`express-notes`](express-notes/) | small, ~200 lines | 12 (Vitest + supertest) | Simple layering, existing-test mapping |
| [`express-shop`](express-shop/) | medium, ~850 lines, 8 modules | 16 | Auth, DI container, cross-module dependencies, business rules |
| [`nest-tasks`](nest-tasks/) | small, ~300 lines, NestJS 12 | 14 (Vitest + supertest) | Modules, DI with a token, a pipe and a guard (#96) |
| [`fastify-links`](fastify-links/) | small, ~250 lines, Fastify 5 | 10 (Vitest + app.inject) | Plugins, decorators with module augmentation, hooks, route schemas (#97) |
| [`fullstack-notes`](fullstack-notes/) | small, ~350 lines, React (Vite) + Express, 2 packages | 9 (Vitest + supertest) | The frontend track against the original API, UI checks, mount pages (#92); the deployment track: Dockerfiles, compose, a CI workflow (#100) |
| [`prisma-library`](prisma-library/) | small, ~300 lines, Prisma 7 on SQLite + Express | 7 (Vitest, a migrated SQLite file per test) | The database track: models, migrations, queries, transactions; the API held back until its queries exist (#98) |
| [`prisma-postgres-library`](prisma-postgres-library/) | small, ~300 lines, Prisma 7 on Postgres + Express | 7 (Vitest, a migrated database per test; Postgres on DATABASE_URL) | The database track on Postgres: its checks run against a Postgres container (#116) |
| [`typeorm-library`](typeorm-library/) | small, ~300 lines, TypeORM 1.x on SQLite + Express | 7 (Vitest, a migrated SQLite file per test) | The database track with entities in a relation cycle, migrations as classes (#99) |
| [`drizzle-library`](drizzle-library/) | small, ~300 lines, Drizzle on SQLite + Express | 7 (Vitest, a migrated SQLite file per test) | The database track with tables as variables, drizzle-kit migrations and their journal (#99) |
| [`nextjs-notes`](nextjs-notes/) | small, ~300 lines, Next.js 16 (app router) | 6 (Vitest, route handlers called directly) | One package, two tracks: pages and components (UI checks on mount pages) and route handlers (HTTP checks) (#93) |
| [`vue-notes`](vue-notes/) | small, ~250 lines, Vue 3 (Vite), Pinia, vue-router | 4 (Vitest) | Single-file components in the code graph, UI checks with Vue mount modules (#94) |
| [`angular-notes`](angular-notes/) | small, ~250 lines, Angular 22 (standalone, signals, router) | 3 (Vitest) | Components with their template in the decorator, a service injected, UI checks mounted as main.ts (#95) |
| [`fastapi-notes`](fastapi-notes/) | small, ~250 lines, Python 3.12, FastAPI + Pydantic | 9 (pytest, TestClient) | Python in the code graph: relative and package imports, decorators, classes split by method (#126); the FastAPI profile's golden repo: venv install and step builds (#127), pytest mapping with a conftest that imports the app (#128), routes with router prefixes, uvicorn on PORT (#129) |
| [`django-library`](django-library/) | small, ~400 lines, Python 3.12, Django 6.1 on SQLite | 10 (pytest-django) | the Django profile's golden repo (#130): models and three migrations on the database track (each migration needs its models and the one before; code that uses a model waits for its last migration), a JSON API with views and urls, admin, `manage.py migrate` before `runserver` |
| [`flask-links`](flask-links/) | small, ~500 lines, Python 3.12, Flask 3.1 + SQLAlchemy 2.1 + Alembic on SQLite | 11 (pytest, test client) | the Flask and SQLAlchemy profiles' golden repo (#131): an app factory with blueprints and a session per request on the backend track; models, the engine and queries, and three Alembic migrations on the database track (code that uses a table waits for its last migration); `alembic upgrade head` before the server starts |
| [`go-notes`](go-notes/) | small, ~540 lines, Go 1.26, net/http and the standard library only | 11 (go test, httptest) | the Go golden repo (#132) and the net/http profile's (#133): one package per folder under `internal/` (config, notes, api), imports through go.mod's module path, methods declared apart from their type (in another file, too), a `ServeMux` with method and wildcard patterns; `go build ./...` at every step and `go test -json` mapped to steps |
| [`gin-shop`](gin-shop/) | small, ~600 lines, Go 1.26, Gin 1.12 | 12 (go test, httptest against the engine) | the Gin profile's golden repo (#133): a catalog with stock behind an interface, orders with tax, route groups (`/api/products`), binding tags and validation, a middleware, errors mapped to statuses (404, 409); `go run .` on PORT |
| [`aspnet-notes`](aspnet-notes/) | small, ~570 lines without the generated migrations, C#, .NET 10, ASP.NET Core minimal APIs, EF Core 10 on SQLite | 15 (xUnit: unit tests, a store on a migrated SQLite file, WebApplicationFactory) | the C# golden repo (#134): a solution (`.slnx`) with an app project and a test project referencing it, namespaces spanning folders, records, an interface and its implementation, primary constructors, options, an exception handler, endpoints as an extension method on a route group, top-level statements in Program.cs; `dotnet build` at every step and `dotnet test`'s TRX report mapped to steps. The ASP.NET Core and EF Core profiles' golden repo too (#135): an entity mapped by the DbContext's `DbSet`, two migrations written by `dotnet ef migrations add` (each with its `.Designer.cs`) and the model snapshot, a store implementing the app's interface through EF Core, migrations applied at startup |
| [`express-no-tests`](express-no-tests/) | small, ~250 lines | none | Generated checks only (HTTP requests, commands) |

They are plain npm projects (not part of the pnpm workspace), like most projects users will import;
`fastapi-notes`, `django-library` and `flask-links` are plain Python projects (`pip install -e ".[dev]"`, then `pytest`); `go-notes` and `gin-shop` are Go modules (`go test ./...`); `aspnet-notes` is a .NET solution (`dotnet test AspnetNotes.slnx`). `django-library`'s migrations were written by `makemigrations` and `flask-links`'s by `alembic revision --autogenerate`, one model change at a time.
CI builds and tests them on every pull request.

```bash
cd fixtures/golden/<project>
npm ci
npm run build
npm test   # not for express-no-tests; prisma-postgres-library needs Postgres (below)
```

`prisma-postgres-library` tests on the Postgres server in `DATABASE_URL`
(default `postgresql://library:library@localhost:5432/library`), each test on a new database:

```bash
docker run -d --rm -p 5432:5432 -e POSTGRES_USER=library -e POSTGRES_PASSWORD=library -e POSTGRES_DB=library postgres:16-alpine
```
