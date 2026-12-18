from __future__ import annotations

import hashlib
import subprocess
import sys
from pathlib import Path

from django.core.cache import cache
from django.db.models.fields.files import FieldFile

from .preview_worker import MAX_BYTES

CONTENT_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
}


def thumbnail(field: FieldFile, extension: str) -> bytes:
    """Cache private derivatives by immutable upload name. The caller checks access on every request."""
    digest = hashlib.sha256(field.name.encode()).hexdigest()
    key = f"portfolio-thumbnail:v1:{digest}"
    saved = cache.get(key)
    if saved is not None:
        return saved

    contents = field.read(MAX_BYTES + 1)
    if len(contents) > MAX_BYTES:
        return b""
    worker = Path(__file__).with_name("preview_worker.py")
    mode = "pdf" if extension == ".pdf" else "image"
    try:
        rendered = subprocess.run(
            [sys.executable, "-I", str(worker), mode],
            input=contents,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=6,
            check=True,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        # Encrypted or unreadable documents still have a full viewer and a download.
        rendered = b""
    cache.set(key, rendered, timeout=1800 if rendered else 60)
    return rendered
