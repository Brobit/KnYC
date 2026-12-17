"""The database: the declarative base the models share, and the session factory."""

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


class Base(DeclarativeBase):
    pass


def make_session_factory(url: str) -> sessionmaker[Session]:
    """Sessions on one engine; objects stay readable after a commit."""
    engine = create_engine(url)
    return sessionmaker(engine, expire_on_commit=False)
