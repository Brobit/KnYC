"""Runs the migrations, on the URL the caller set or the app's DATABASE_URL."""

from alembic import context
from sqlalchemy import create_engine, pool

from links import models  # noqa: F401  (registers the tables on Base.metadata)
from links.config import Config
from links.db import Base

config = context.config
url = config.get_main_option("sqlalchemy.url") or Config.DATABASE_URL
target_metadata = Base.metadata


def run_offline() -> None:
    context.configure(url=url, target_metadata=target_metadata, literal_binds=True, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()


def run_online() -> None:
    engine = create_engine(url, poolclass=pool.NullPool)
    with engine.connect() as connection:
        # Batch mode: SQLite can't alter most columns in place, Alembic copies the table instead.
        context.configure(connection=connection, target_metadata=target_metadata, render_as_batch=True)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_offline()
else:
    run_online()
