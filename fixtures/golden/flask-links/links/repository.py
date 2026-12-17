"""Queries on the tables. They don't commit: the services decide when a change is kept."""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import Click, Link


def add_link(session: Session, slug: str, url: str, title: str | None = None) -> Link:
    link = Link(slug=slug, url=url, title=title)
    session.add(link)
    session.flush()
    return link


def find_link(session: Session, slug: str) -> Link | None:
    return session.scalar(select(Link).where(Link.slug == slug))


def list_links(session: Session) -> list[Link]:
    return list(session.scalars(select(Link).order_by(Link.id)))


def record_click(session: Session, link: Link) -> Click:
    click = Click(link=link)
    session.add(click)
    return click


def click_count(session: Session, link: Link) -> int:
    return session.scalar(select(func.count(Click.id)).where(Click.link_id == link.id)) or 0


def delete_link(session: Session, link: Link) -> None:
    session.delete(link)
