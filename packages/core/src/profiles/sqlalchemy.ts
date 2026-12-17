// SQLAlchemy with Alembic (#131, golden repo flask-links on SQLite). An ORM next to a web
// framework (Flask, FastAPI), like Prisma next to Express: its rules place the database track's
// files (the models, the engine and sessions, the queries, Alembic's migrations), the web
// framework's place the rest.

import type { Profile } from "./types.ts";

export const sqlalchemy: Profile = {
  id: "sqlalchemy",
  label: "SQLAlchemy",
  kind: "database",
  trackRules: [
    { glob: "alembic.ini", track: "database" },
    { glob: "**/alembic/**", track: "database" },
    // Flask-Migrate keeps Alembic's folder under migrations/.
    { glob: "**/migrations/**", track: "database" },
    { glob: "**/{models,db,database,repository,repositories,queries}.py", track: "database" },
    { glob: "**/{models,db,database,repositories,queries}/**", track: "database" },
  ],
  // Not used: a file no rule places gets the web framework's default track.
  defaultTrack: "backend",
  buildOrder: [
    "the declarative base (a DeclarativeBase subclass) and the function that creates the engine and the sessions",
    "the models with no foreign key: `__tablename__` and one `Mapped[...]` attribute per column",
    "the models that hold a foreign key to them, with the relationship() on both sides",
    "Alembic's environment (alembic.ini, env.py with the models' metadata) and the first migration that creates those tables",
    "each later model change with the migration that makes it, in order",
    "queries on the tables (select() run through the session), then the ones that write",
  ],
  check: {
    hints: [
      "models and migrations: a pytest test that applies the migrations to a fresh SQLite file (the recipe below), then adds rows through a session and reads them back, through the relationships too",
      "a migration's tables and columns: `sqlalchemy.inspect(engine).get_table_names()` and `get_columns(table)` on the migrated file",
      "queries: the project's own tests where they cover them, else a test on a fresh migrated file that calls the query with a session and compares what it returns",
      "a fresh database per test: give the recipe's URL to the project's own engine or session factory; never call `Base.metadata.create_all`, which would skip the migrations being checked",
    ],
    fallback: "unit-test",
    // Tested on flask-links: env.py takes `sqlalchemy.url` from the config the caller passes.
    recipe: `from alembic import command
from alembic.config import Config


def fresh_database(tmp_path) -> str:
    """A new SQLite file with every migration applied; returns its URL."""
    url = f"sqlite:///{(tmp_path / 'test.db').as_posix()}"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "head")
    return url`,
  },
  lessonHints: [
    "A model is a class on the declarative base: `__tablename__` names its table, each `Mapped[...]` attribute is a column (`Mapped[str | None]` allows NULL), and `mapped_column()` adds the details (primary key, unique, length, default).",
    "ForeignKey(\"links.id\") is the column that points to another table's row; relationship() is the Python side of it (link.clicks, click.link) and has no column of its own; back_populates keeps both sides in step.",
    "A Session is a unit of work: add() and delete() change objects in memory, commit() writes them in one transaction, rollback() forgets them; select(Link).where(...) builds a query that session.scalars() or session.scalar() runs.",
    "Alembic keeps the tables in step with the models: `alembic revision --autogenerate -m \"what changed\"` compares the models with the database and writes a migration, `alembic upgrade head` applies the ones not applied yet.",
    "Each migration names the one before it (down_revision), so they apply in order; SQLite can't alter most columns in place, so Alembic's batch mode copies the table.",
  ],
};
