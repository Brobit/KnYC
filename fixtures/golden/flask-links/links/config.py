"""Settings, read from the environment."""

import os


class Config:
    DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///links.db")
    # Length of the slugs the app makes up when the client gives none.
    SLUG_LENGTH = int(os.environ.get("LINKS_SLUG_LENGTH", "6"))
    TESTING = False
