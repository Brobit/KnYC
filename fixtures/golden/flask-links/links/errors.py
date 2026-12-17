"""Errors the services raise, with the HTTP status the app answers them with."""


class LinkError(Exception):
    status = 400


class InvalidUrl(LinkError):
    pass


class InvalidSlug(LinkError):
    pass


class SlugTaken(LinkError):
    status = 409


class LinkNotFound(LinkError):
    status = 404
