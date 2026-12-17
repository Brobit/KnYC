"""The lending rules: one loan per book at a time, a few books per borrower."""
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from .models import Book, Loan


class LendingError(Exception):
    """A loan the rules don't allow."""


class AlreadyOnLoan(LendingError):
    def __init__(self, book: Book):
        super().__init__(f"{book.title} is already on loan")


class NotOnLoan(LendingError):
    def __init__(self, book: Book):
        super().__init__(f"{book.title} isn't on loan")


class TooManyLoans(LendingError):
    def __init__(self, borrower: str):
        super().__init__(f"{borrower} already has {settings.MAX_LOANS_PER_BORROWER} books")


@transaction.atomic
def borrow(book: Book, borrower: str) -> Loan:
    if book.on_loan:
        raise AlreadyOnLoan(book)
    if Loan.objects.filter(borrower=borrower, returned_at__isnull=True).count() >= settings.MAX_LOANS_PER_BORROWER:
        raise TooManyLoans(borrower)
    return Loan.objects.create(book=book, borrower=borrower)


@transaction.atomic
def give_back(book: Book) -> Loan:
    loan = book.loans.filter(returned_at__isnull=True).first()
    if loan is None:
        raise NotOnLoan(book)
    loan.returned_at = timezone.now()
    loan.save(update_fields=["returned_at"])
    return loan
