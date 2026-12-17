from sqlalchemy import inspect

from links.models import Click, Link


def test_migrations_create_the_tables(session):
    inspector = inspect(session.get_bind())
    assert {"links", "clicks"} <= set(inspector.get_table_names())
    assert "title" in {c["name"] for c in inspector.get_columns("links")}


def test_clicks_belong_to_their_link(session):
    link = Link(slug="docs", url="https://example.com/docs")
    link.clicks.append(Click())
    session.add(link)
    session.commit()
    assert session.get(Link, link.id).clicks[0].link_id == link.id

    session.delete(link)
    session.commit()
    assert session.query(Click).count() == 0
