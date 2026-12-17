"""The app factory."""

from flask import Flask

from .blueprints import api, health, redirect
from .config import Config
from .db import make_session_factory
from .errors import LinkError
from .session import close_session


def create_app(overrides: dict | None = None) -> Flask:
    app = Flask(__name__)
    app.config.from_object(Config)
    app.config.update(overrides or {})
    app.extensions["links_db"] = make_session_factory(app.config["DATABASE_URL"])
    app.teardown_appcontext(close_session)

    @app.errorhandler(LinkError)
    def link_error(error: LinkError):
        return {"error": str(error)}, error.status

    app.register_blueprint(health.bp)
    app.register_blueprint(api.bp)
    app.register_blueprint(redirect.bp)
    return app
