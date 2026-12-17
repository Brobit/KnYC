"""Short links: /<slug> redirects to the link's URL."""

from flask import Blueprint, redirect

from .. import services
from ..session import get_session

bp = Blueprint("redirect", __name__)


@bp.get("/<slug>")
def follow(slug: str):
    return redirect(services.follow(get_session(), slug), code=302)
