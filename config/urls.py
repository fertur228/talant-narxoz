from django.http import HttpRequest, HttpResponse
from django.shortcuts import redirect, render
from django.templatetags.static import static
from django.urls import include, path

from jobs.views import board


def home(request: HttpRequest) -> HttpResponse:
    if not request.user.is_authenticated:
        return render(request, "jobs/home.html")
    if request.user.role == "university":
        return redirect("students:catalog")
    if request.user.role == "company":
        return redirect("jobs:manage")
    return board(request)


def favicon(request: HttpRequest) -> HttpResponse:
    return redirect(static("assets/academic-cap.ico"))


urlpatterns = [
    path("", home, name="home"),
    path("favicon.ico", favicon),
    path("accounts/", include("accounts.urls")),
    path("students/", include("students.urls")),
    path("skills/", include("skills.urls")),
    path("jobs/", include("jobs.urls")),
]
