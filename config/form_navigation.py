"""Keep session-specific HTML fresh and preserve form redirects and flash messages."""

from collections.abc import Callable

from django.http import HttpRequest, HttpResponse
from django.utils.cache import add_never_cache_headers


def form_redirects(get_response: Callable[[HttpRequest], HttpResponse]) -> Callable:
    def middleware(request: HttpRequest) -> HttpResponse:
        response = get_response(request)
        # Even public Django pages render the current session's navigation and messages.
        if response.headers.get("Content-Type", "").startswith("text/html"):
            add_never_cache_headers(response)
        if (
            request.method == "POST"
            and request.headers.get("X-Talant-Form") == "1"
            and response.status_code in {301, 302, 303}
            and response.has_header("Location")
        ):
            response["X-Talant-Location"] = response["Location"]
            del response["Location"]
            response.status_code = 204
            response["Cache-Control"] = "no-store"
        return response

    return middleware
