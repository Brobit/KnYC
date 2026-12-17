import pytest

from catalog import services
from catalog.models import Author, Book

pytestmark = pytest.mark.django_db


@pytest.fixture
def books():
    author = Author.objects.create(name="Italo Calvino")
    return [Book.objects.create(title=f"Book {i}", author=author) for i in range(5)]


def test_a_book_is_lent_once_at_a_time(books):
    services.borrow(books[0], "Ana")
    with pytest.raises(services.AlreadyOnLoan):
        services.borrow(books[0], "Ben")


def test_a_borrower_has_at_most_three_books(books, settings):
    settings.MAX_LOANS_PER_BORROWER = 3
    for book in books[:3]:
        services.borrow(book, "Ana")
    with pytest.raises(services.TooManyLoans):
        services.borrow(books[3], "Ana")


def test_giving_back_ends_the_loan(books):
    services.borrow(books[0], "Ana")
    loan = services.give_back(books[0])
    assert loan.returned_at is not None and not books[0].on_loan
    with pytest.raises(services.NotOnLoan):
        services.give_back(books[0])
