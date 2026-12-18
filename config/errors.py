from django.http import HttpRequest, HttpResponse
from django.shortcuts import render


def csrf_failure(request: HttpRequest, reason: str = "") -> HttpResponse:
    return render(
        request,
        "accounts/notice.html",
        {
            "heading": "Обновите страницу",
            "body": "Не удалось подтвердить отправку формы. Вернитесь на страницу, обновите её и повторите действие.",
        },
        status=403,
    )
