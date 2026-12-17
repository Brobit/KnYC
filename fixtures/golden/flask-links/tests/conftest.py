import pytest
from alembic import command
from alembic.config import Config as AlembicConfig

from links import create_app
from links.db import make_session_factory


@pytest.fixture
def database_url(tmp_path):
    """A fresh SQLite file with every migration applied."""
    url = f"sqlite:///{(tmp_path / 'test.db').as_posix()}"
    config = AlembicConfig("alembic.ini")
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "head")
    return url


@pytest.fixture
def session(database_url):
    with make_session_factory(database_url)() as session:
        yield session


@pytest.fixture
def client(database_url):
    app = create_app({"DATABASE_URL": database_url, "TESTING": True})
    return app.test_client()
