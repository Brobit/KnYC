import pytest

from catalog.models import Author

pytestmark = pytest.mark.django_db


def test_health(client):
    assert client.get("/health").json() == {"ok": True}


def test_creates_lists_and_reads_books(client):
    author = Author.objects.create(name="Ted Chiang")
    created = client.post("/books/", {"title": "Exhalation", "author_id": author.id, "published_year": 2019}, content_type="application/json")
    assert created.status_code == 201
    book = created.json()
    assert book["author"] == {"id": author.id, "name": "Ted Chiang"} and book["on_loan"] is False
    assert [b["title"] for b in client.get("/books/").json()["books"]] == ["Exhalation"]
    assert client.get(f"/books/{book['id']}/").json()["published_year"] == 2019
    assert client.get("/books/999/").status_code == 404


def test_rejects_a_book_without_title_or_author(client):
    assert client.post("/books/", {"author_id": 1}, content_type="application/json").json() == {"error": "title is required"}
    assert client.post("/books/", {"title": "x", "author_id": 999}, content_type="application/json").status_code == 400


def test_borrows_and_returns_a_book(client):
    author = Author.objects.create(name="N. K. Jemisin")
    book = client.post("/books/", {"title": "The Fifth Season", "author_id": author.id}, content_type="application/json").json()
    borrowed = client.post(f"/books/{book['id']}/borrow", {"borrower": "Ana"}, content_type="application/json")
    assert borrowed.status_code == 201 and borrowed.json()["borrower"] == "Ana"
    again = client.post(f"/books/{book['id']}/borrow", {"borrower": "Ben"}, content_type="application/json")
    assert again.status_code == 409
    returned = client.post(f"/books/{book['id']}/return")
    assert returned.status_code == 200 and returned.json()["returned_at"] is not None
    assert client.post(f"/books/{book['id']}/return").status_code == 409
