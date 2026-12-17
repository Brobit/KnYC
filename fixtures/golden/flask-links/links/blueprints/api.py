"""The JSON API on links."""

from flask import Blueprint, current_app, request

from .. import repository, services
from ..models import Link
from ..session import get_session

bp = Blueprint("api", __name__, url_prefix="/links")


def as_json(link: Link) -> dict:
    return {"slug": link.slug, "url": link.url, "title": link.title}


@bp.get("")
def list_links():
    return {"links": [as_json(link) for link in repository.list_links(get_session())]}


@bp.post("")
def create_link():
    body = request.get_json(silent=True) or {}
    link = services.shorten(
        get_session(),
        body.get("url", ""),
        slug=body.get("slug"),
        title=body.get("title"),
        slug_length=current_app.config["SLUG_LENGTH"],
    )
    return as_json(link), 201


@bp.get("/<slug>")
def get_link(slug: str):
    return as_json(services.resolve(get_session(), slug))


@bp.get("/<slug>/stats")
def link_stats(slug: str):
    return services.stats(get_session(), slug)


@bp.delete("/<slug>")
def delete_link(slug: str):
    services.remove(get_session(), slug)
    return "", 204
