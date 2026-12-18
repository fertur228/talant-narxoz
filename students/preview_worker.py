"""Render a single private attachment from stdin. The web process enforces a wall timeout."""

from __future__ import annotations

import math
import sys
import warnings
from io import BytesIO

from PIL import Image, ImageOps

MAX_BYTES = 10 * 1024 * 1024
BOUNDS = (720, 480)


def render_pdf(data: bytes) -> Image.Image:
    import pypdfium2 as pdfium

    with pdfium.PdfDocument(data) as document:
        page = document[0]
        try:
            width, height = page.get_size()
            if not all(math.isfinite(edge) and edge > 0 for edge in (width, height)):
                raise ValueError("Invalid page dimensions")
            scale = min(BOUNDS[0] / width, BOUNDS[1] / height)
            bitmap = page.render(scale=scale, draw_annots=True)
            try:
                return bitmap.to_pil().convert("RGB")
            finally:
                bitmap.close()
        finally:
            page.close()


def render_image(data: bytes) -> Image.Image:
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    with Image.open(BytesIO(data), formats=("JPEG", "PNG", "WEBP")) as original:
        # Scale before orientation and compositing to avoid redundant full-size copies.
        original.thumbnail((max(BOUNDS), max(BOUNDS)), Image.Resampling.LANCZOS)
        oriented = ImageOps.exif_transpose(original).convert("RGBA")
    oriented.thumbnail(BOUNDS, Image.Resampling.LANCZOS)
    result = Image.new("RGB", oriented.size, "white")
    result.paste(oriented, mask=oriented.getchannel("A"))
    return result


def main() -> None:
    if sys.platform.startswith("linux"):
        import resource

        # Bound native decoder allocations inside the production container.
        limit = 640 * 1024 * 1024
        _, hard = resource.getrlimit(resource.RLIMIT_AS)
        resource.setrlimit(resource.RLIMIT_AS, (min(limit, hard) if hard >= 0 else limit, hard))
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Attachment exceeds size limit")
    render = render_pdf if sys.argv[1] == "pdf" else render_image
    with render(data) as preview:
        preview.save(sys.stdout.buffer, "WEBP", quality=86, method=3)


if __name__ == "__main__":
    main()
