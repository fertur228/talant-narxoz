"""Read genuine WordprocessingML in two browsers using only the site's local modules."""

from __future__ import annotations

from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
RELS = "http://schemas.openxmlformats.org/package/2006/relationships"
TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml."
NAME = "Сейітқызы Әсел"


def make_docx(*, document=None):
    parts = {
        "[Content_Types].xml": f"""<Types xmlns="{TYPES}">
          <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
          <Override PartName="/word/document.xml" ContentType="{MIME}document.main+xml"/>
          <Override PartName="/word/header1.xml" ContentType="{MIME}header+xml"/></Types>""",
        "_rels/.rels": f'<Relationships xmlns="{RELS}"><Relationship Id="doc" Type="{R}/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": document
        or f"""<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>
          <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>{NAME}</w:t></w:r></w:p>
          <w:p><w:r><w:t>Py</w:t></w:r><w:r><w:t>thon и Python</w:t></w:r></w:p>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>SQL</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          <w:p><w:hyperlink r:id="social"><w:r><w:t>Мои работы</w:t></w:r></w:hyperlink></w:p>
          <w:p><w:r><w:t>Telegram: @talant_resume</w:t></w:r></w:p>
          <w:p><w:del><w:r><w:delText>Figma</w:delText></w:r></w:del></w:p>
          <w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>Django</w:t></w:r></w:p>
          <w:sectPr><w:headerReference r:id="hdr"/></w:sectPr></w:body></w:document>""",
        "word/_rels/document.xml.rels": f"""<Relationships xmlns="{RELS}">
          <Relationship Id="hdr" Type="{R}/header" Target="header1.xml"/>
          <Relationship Id="social" Type="{R}/hyperlink" TargetMode="External" Target="https://github.com/portfolio-demo"/></Relationships>""",
        "word/header1.xml": f"""<w:hdr xmlns:w="{W}" xmlns:r="{R}"><w:p><w:hyperlink r:id="network"><w:r>
          <w:t>Профессиональный профиль</w:t></w:r></w:hyperlink></w:p></w:hdr>""",
        "word/_rels/header1.xml.rels": f"""<Relationships xmlns="{RELS}"><Relationship Id="network"
          Type="{R}/hyperlink" TargetMode="External" Target="https://www.linkedin.com/in/portfolio-demo/"/></Relationships>""",
    }
    result = BytesIO()
    with ZipFile(result, "w", ZIP_DEFLATED) as zip_file:
        for name, content in parts.items():
            zip_file.writestr(name, content)
    return result.getvalue()


def main():
    with TemporaryDirectory() as folder, sync_playwright() as playwright:
        archive = make_docx()
        path = Path(folder) / "Резюме.docx"
        path.write_bytes(archive)
        for engine in (playwright.chromium, playwright.webkit):
            browser = engine.launch(channel="chrome") if engine.name == "chromium" else engine.launch()
            page = browser.new_page()
            hosts = []

            def serve(route):
                url = urlparse(route.request.url)
                hosts.append(url.hostname)
                if url.hostname != "resume.test":
                    route.abort()
                elif url.path.startswith("/static/"):
                    rel = url.path.removeprefix("/static/")
                    root = ROOT / ("students/static" if rel.startswith("students/") else "static")
                    route.fulfill(path=root / rel, content_type="text/javascript")
                else:
                    route.fulfill(body='<input type="file">', content_type="text/html")

            page.route("**/*", serve)
            page.goto("http://resume.test/")

            def parse(doc):
                path.write_bytes(doc)
                page.locator("input").set_input_files(path)
                return page.evaluate("""async () => {
                  const {openWordResume} = await import('/static/students/resume-word.mjs');
                  try {
                    const doc = await openWordResume(document.querySelector('input').files[0], [['Python'],['SQL']]);
                    const data = {items:doc.items, paragraphs:doc.pages.flatMap(p=>p.paragraphs), hasText:doc.hasText};
                    doc.destroy();
                    return data;
                  } catch (error) {return {error:error.message};}
                }""")

            data = parse(archive)
            assert data["hasText"] and len(data["items"]) == 5, data
            values = {item["id"]: item["value"] for item in data["items"]}
            hits = [
                (p["text"][m["start"] : m["end"]], values[m["id"]])
                for p in data["paragraphs"]
                for m in p["marks"]
            ]
            assert hits.count(("Python", "Python")) == 2 and ("SQL", "SQL") in hits
            assert ("Мои работы", "https://github.com/portfolio-demo") in hits
            assert ("Профессиональный профиль", "https://www.linkedin.com/in/portfolio-demo/") in hits
            assert ("@talant_resume", "https://t.me/talant_resume") in hits
            assert any(p["text"] == NAME and p["heading"] for p in data["paragraphs"])
            assert all(s not in values.values() for s in ["Figma", "Django"])
            assert "прочитать" in parse(b"invalid document")["error"]
            assert "прочитать" in parse(bytes.fromhex("d0cf11e0a1b11ae1") + b"truncated")["error"]
            assert "прочитать" in parse(make_docx(document="<!DOCTYPE r><r/>"))["error"]
            assert "много текста" in parse(make_docx(document="x" * (13 * 1024 * 1024)))["error"]
            assert set(hosts) == {"resume.test"}, hosts
            browser.close()
            print(
                engine.name,
                "DOCX heading, split runs, table, labeled links, deduplication and format errors OK",
            )


if __name__ == "__main__":
    main()
