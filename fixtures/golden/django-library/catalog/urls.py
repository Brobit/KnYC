from django.urls import path

from . import views

urlpatterns = [
    path("health", views.health, name="health"),
    path("books/", views.books, name="books"),
    path("books/<int:book_id>/", views.book_detail, name="book-detail"),
    path("books/<int:book_id>/borrow", views.borrow, name="book-borrow"),
    path("books/<int:book_id>/return", views.give_back, name="book-return"),
]
