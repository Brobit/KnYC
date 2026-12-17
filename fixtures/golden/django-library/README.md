# django-library

A small library API in Django 6.1 on SQLite: authors, books and loans, as JSON.

```bash
pip install -e ".[dev]"
python manage.py migrate
python manage.py runserver
pytest
```

- `GET /health`
- `GET /books/` (`?author=<id>`), `POST /books/` `{"title", "author_id", "published_year"}`
- `GET /books/<id>/`
- `POST /books/<id>/borrow` `{"borrower"}` (409 when the book is already on loan), `POST /books/<id>/return`
