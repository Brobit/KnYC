# flask-links

A small link shortener in Flask 3.1 with SQLAlchemy 2.1 and Alembic on SQLite: links, the clicks
on them, and a redirect.

```bash
pip install -e ".[dev]"
alembic upgrade head
flask --app wsgi run
pytest
```

- `GET /health`
- `GET /links`, `POST /links` `{"url", "slug"?, "title"?}` (409 when the slug is taken)
- `GET /links/<slug>`, `DELETE /links/<slug>`
- `GET /links/<slug>/stats` (the number of clicks)
- `GET /<slug>`: redirects to the link's URL and counts a click
