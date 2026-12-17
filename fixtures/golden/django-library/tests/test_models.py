import pytest

from catalog.models import Author, Book, Loan

pytestmark = pytest.mark.django_db


def test_authors_and_books_read_well():
    author = Author.objects.create(name="Ursula K. Le Guin")
    book = Book.objects.create(title="The Dispossessed", author=author, published_year=1974)
    assert str(author) == "Ursula K. Le Guin"
    assert str(book) == "The Dispossessed (Ursula K. Le Guin)"


def test_books_are_listed_by_title():
    author = Author.objects.create(name="Octavia Butler")
    Book.objects.create(title="Kindred", author=author)
    Book.objects.create(title="Dawn", author=author)
    assert [b.title for b in Book.objects.all()] == ["Dawn", "Kindred"]


def test_a_book_is_on_loan_until_it_comes_back():
    book = Book.objects.create(title="Solaris", author=Author.objects.create(name="Stanislaw Lem"))
    assert not book.on_loan
    loan = Loan.objects.create(book=book, borrower="Ana")
    assert book.on_loan and loan.active
    assert str(loan) == "Solaris (Stanislaw Lem) to Ana"
