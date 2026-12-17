"""The app the server runs (`flask --app wsgi run`)."""

from links import create_app

app = create_app()
