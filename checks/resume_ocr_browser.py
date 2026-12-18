"""Verify the browser-only OCR path with a generated scan, mixed PDF and cancellation."""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright
from pypdf import PdfWriter

ROOT = Path(__file__).resolve().parents[1]


def scanned_page():
    image = Image.new("RGB", (1250, 1600), "white")
    draw = ImageDraw.Draw(image)
    font_path = ROOT / "static/assets/inter.ttf"
    heading = ImageFont.truetype(font_path, 57)
    body = ImageFont.truetype(font_path, 40)
    for y, text, font in (
        (100, "Проекты", heading),
        (225, "Карта кампуса", heading),
        (325, "Статус: Завершён", body),
        (425, "Разработала сервис на Python.", body),
        (610, "Сертификаты", heading),
        (715, "Основы аналитики", heading),
        (815, "Организация: Академия", body),
        (1030, "Контакты", heading),
        (1120, "github.com/example", body),
        (1230, "Қазақстан Республикасы", body),
        (1320, "resume@example.org", body),
        (1420, "+7 701 555 0116", body),
    ):
        draw.text((120, y), text, fill="black", font=font)
    result = BytesIO()
    image.save(result, "PDF", resolution=160)
    result.seek(0)
    return result


class QuietFiles(SimpleHTTPRequestHandler):
    def do_GET(self):
        if getattr(self.server, "fail_ocr", False) and self.path.endswith("/worker.min.js"):
            self.send_error(503)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as pw:
        fixture = Path(tmp)
        (fixture / "static").mkdir()
        (fixture / "static/students").symlink_to(ROOT / "students/static/students", target_is_directory=True)
        (fixture / "static/vendor").symlink_to(ROOT / "static/vendor", target_is_directory=True)
        (fixture / "index.html").write_text("<!doctype html><meta charset=utf-8><title>OCR test</title>")
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietFiles, directory=fixture))
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        try:
            chrome = pw.chromium.launch(channel="chrome")
            page = chrome.new_page()
            page.set_content("<h1>Education</h1><p>Data science and design. " + "Studied engineering. " * 10 + "</p>")
            native = page.pdf()
            chrome.close()
            (fixture / "scan.pdf").write_bytes(scanned_page().getvalue())
            mixed = PdfWriter()
            mixed.append(BytesIO(native))
            mixed.append(scanned_page())
            mixed.write(fixture / "mixed.pdf")
            (fixture / "text.pdf").write_bytes(native)
            for engine in (pw.chromium, pw.webkit):
                browser = engine.launch(channel="chrome") if engine.name == "chromium" else engine.launch()
                context = browser.new_context(locale="ru-RU")
                requests = []
                context.on("request", lambda request: requests.append(request.url))
                page = context.new_page()
                page.goto(origin)
                page.evaluate("""async () => {
                  const {openResume} = await import('/static/students/resume-extract.mjs');
                  window.readPDF = async (name, cancel) => {
                    const file = await (await fetch(name)).blob(), control = new AbortController(), scanned = [];
                    try {
                      const doc = await openResume(file, [['Python']], {signal: control.signal, onProgress(page,total,stage){
                        if(stage === 'ocr') { scanned.push(page); if(cancel) setTimeout(()=>control.abort(), 50); }
                      }});
                      const result = {scanned, skipped:doc.ocrSkipped, entries:doc.entries.map(e=>e.fields.title),
                        skills:doc.items.filter(i=>i.kind==='skill').map(i=>i.value),
                        contacts:doc.items.filter(i=>i.kind==='contact').map(i=>i.value),
                        markedContacts:doc.items.filter(i=>i.kind==='contact' && doc.pages.some(p=>
                          p.marks.some(m=>m.id===i.id && m.width>0 && m.height>0))).map(i=>i.field),
                        text:doc.sourceLines.map(l=>l.text).join(" "), boxes:doc.pages.map(p=>p.blocks.length)};
                      await doc.destroy(); return result;
                    } catch(error) { return {error:error.name,scanned}; }
                  };
                }""")
                assert page.evaluate("() => readPDF('text.pdf')")["scanned"] == []
                assert not any("tesseract/" in url for url in requests)
                server.fail_ocr = True
                retained = page.evaluate("() => readPDF('mixed.pdf')")
                assert retained["skipped"] == [2] and "Education" in retained["text"], retained
                server.fail_ocr = False
                requests.clear()
                result = page.evaluate("() => readPDF('mixed.pdf')")
                assert result["scanned"] == [2] and result["skipped"] == [], result
                assert result["entries"] == ["Карта кампуса", "Основы аналитики"] and result["boxes"] == [0, 2], result
                assert "Python" in result["skills"], result
                assert "https://github.com/example" in result["contacts"] and "Қазақстан" in result["text"], result
                assert {"phone", "contact_email"} <= set(result["markedContacts"]), result
                pure = page.evaluate("() => readPDF('scan.pdf')")
                assert pure["scanned"] == [1] and pure["entries"] == result["entries"], pure
                aborted = page.evaluate("() => readPDF('mixed.pdf', true)")
                assert aborted == {"error": "AbortError", "scanned": [2]}, aborted
                assert {urlsplit(url).netloc for url in requests if url.startswith("http")} == {urlsplit(origin).netloc}
                browser.close()
                print(engine.name, "native page skipped, scanned project fields/geometry and skill, cancellation, same-origin only OK")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
