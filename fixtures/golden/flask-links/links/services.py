"""The rules: which URLs and slugs are accepted, and what following a link does."""

import re
import secrets
import string
from urllib.parse import urlparse

from sqlalchemy.orm import Session

from . import repository
from .errors import InvalidSlug, InvalidUrl, LinkNotFound, SlugTaken
from .models import Link

ALPHABET = string.ascii_letters + string.digits
SLUG = re.compile(r"[A-Za-z0-9_-]{1,32}")


def new_slug(length: int) -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(length))


def shorten(session: Session, url: str, slug: str | None = None, title: str | None = None, slug_length: int = 6) -> Link:
    parsed = urlparse(url or "")
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise InvalidUrl(f"not an http(s) URL: {url!r}")
    if slug is None:
        slug = new_slug(slug_length)
        while repository.find_link(session, slug) is not None:
            slug = new_slug(slug_length)
    elif not SLUG.fullmatch(slug):
        raise InvalidSlug(f"slugs are 1 to 32 letters, digits, - or _: {slug!r}")
    elif repository.find_link(session, slug) is not None:
        raise SlugTaken(f"slug already taken: {slug}")
    link = repository.add_link(session, slug, url, title)
    session.commit()
    return link


def resolve(session: Session, slug: str) -> Link:
    link = repository.find_link(session, slug)
    if link is None:
        raise LinkNotFound(f"no link {slug}")
    return link


def follow(session: Session, slug: str) -> str:
    """The URL to redirect to; the click is counted."""
    link = resolve(session, slug)
    repository.record_click(session, link)
    session.commit()
    return link.url


def stats(session: Session, slug: str) -> dict:
    link = resolve(session, slug)
    return {"slug": link.slug, "clicks": repository.click_count(session, link)}


def remove(session: Session, slug: str) -> None:
    repository.delete_link(session, resolve(session, slug))
    session.commit()
