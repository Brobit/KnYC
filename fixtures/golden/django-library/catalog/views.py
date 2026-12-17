"""A JSON API over the catalog. POST bodies are JSON; errors are {"error": "..."}."""
import json

from django.http import HttpRequest, JsonResponse
from django.shortcuts import get_object_or_404
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from . import services
from .models import Author, Book, Loan


def book_json(book: Book) -> dict:
    return {
        "id": book.id,
        "title": book.title,
        "author": {"id": book.author_id, "name": book.author.name},
        "published_year": book.published_year,
        "on_loan": book.on_loan,
    }


def loan_json(loan: Loan) -> dict:
    return {
        "id": loan.id,
        "book_id": loan.book_id,
        "borrower": loan.borrower,
        "borrowed_at": loan.borrowed_at.isoformat(),
        "returned_at": loan.returned_at.isoformat() if loan.returned_at else None,
    }


def body(request: HttpRequest) -> dict:
    try:
        data = json.loads(request.body or b"{}")
    except json.JSONDecodeError:
        return {}
    return data if isinstance(data, dict) else {}


@require_GET
def health(request: HttpRequest) -> JsonResponse:
    return JsonResponse({"ok": True})


@csrf_exempt
@require_http_methods(["GET", "POST"])
def books(request: HttpRequest) -> JsonResponse:
    if request.method == "GET":
        found = Book.objects.select_related("author")
        if author := request.GET.get("author"):
            found = found.filter(author_id=author)
        return JsonResponse({"books": [book_json(b) for b in found]})
    data = body(request)
    title = str(data.get("title", "")).strip()
    if not title:
        return JsonResponse({"error": "title is required"}, status=400)
    author = Author.objects.filter(id=data.get("author_id")).first()
    if author is None:
        return JsonResponse({"error": "unknown author"}, status=400)
    book = Book.objects.create(title=title, author=author, published_year=data.get("published_year"))
    return JsonResponse(book_json(book), status=201)


@require_GET
def book_detail(request: HttpRequest, book_id: int) -> JsonResponse:
    book = get_object_or_404(Book.objects.select_related("author"), id=book_id)
    return JsonResponse(book_json(book))


@csrf_exempt
@require_POST
def borrow(request: HttpRequest, book_id: int) -> JsonResponse:
    book = get_object_or_404(Book, id=book_id)
    borrower = str(body(request).get("borrower", "")).strip()
    if not borrower:
        return JsonResponse({"error": "borrower is required"}, status=400)
    try:
        loan = services.borrow(book, borrower)
    except services.LendingError as error:
        return JsonResponse({"error": str(error)}, status=409)
    return JsonResponse(loan_json(loan), status=201)


@csrf_exempt
@require_POST
def give_back(request: HttpRequest, book_id: int) -> JsonResponse:
    book = get_object_or_404(Book, id=book_id)
    try:
        loan = services.give_back(book)
    except services.NotOnLoan as error:
        return JsonResponse({"error": str(error)}, status=409)
    return JsonResponse(loan_json(loan))
