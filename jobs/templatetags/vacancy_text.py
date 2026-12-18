import re
from collections.abc import Iterator
from itertools import groupby

from django import template
from django.utils.html import format_html, format_html_join
from django.utils.safestring import mark_safe

register = template.Library()
_BULLET = re.compile(r"^[•*–-]\s+(.+)$")


def _lines(value: str) -> Iterator[tuple[str, str]]:
    for raw in value.splitlines():
        line = raw.strip()
        if not line:
            yield "break", ""
        elif bullet := _BULLET.match(line):
            yield "list", bullet.group(1)
        else:
            yield "paragraph", line


@register.filter
def vacancy_prose(value: str) -> str:
    blocks = []
    for kind, lines in groupby(_lines(value), key=lambda item: item[0]):
        content = ((text,) for _, text in lines)
        if kind == "list":
            blocks.append(format_html("<ul>{}</ul>", format_html_join("", "<li>{}</li>", content)))
        elif kind == "paragraph":
            blocks.append(format_html("<p>{}</p>", format_html_join(mark_safe("<br>"), "{}", content)))
    return format_html_join("", "{}", ((block,) for block in blocks))
