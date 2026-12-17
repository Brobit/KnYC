import pytest

from links import services
from links.errors import InvalidUrl, SlugTaken


def test_shorten_makes_up_a_slug(session):
    link = services.shorten(session, "https://example.com", slug_length=8)
    assert len(link.slug) == 8
    assert services.resolve(session, link.slug).url == "https://example.com"


def test_shorten_rejects_what_is_not_a_url(session):
    with pytest.raises(InvalidUrl):
        services.shorten(session, "ftp://example.com")


def test_a_slug_is_taken_once(session):
    services.shorten(session, "https://example.com", slug="home")
    with pytest.raises(SlugTaken):
        services.shorten(session, "https://example.org", slug="home")


def test_following_a_link_counts_a_click(session):
    services.shorten(session, "https://example.com", slug="ex")
    assert services.follow(session, "ex") == "https://example.com"
    assert services.stats(session, "ex") == {"slug": "ex", "clicks": 1}
