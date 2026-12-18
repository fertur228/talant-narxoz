"""Exercise the shared, browser-only review form with synthetic matches and a controllable save."""

from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HARNESS = """<!doctype html><html lang="ru" class="tn-ui"><head><meta charset=utf-8>
<meta name=viewport content="width=device-width, initial-scale=1">
<link rel=stylesheet href="/static/design.css"><link rel=stylesheet href="/static/forms.css">
<link rel=stylesheet href="/static/entry-dialog.css"><link rel=stylesheet href="/static/students/resume-import.css">
<link rel=stylesheet href="/static/students/resume-entry-review.css"></head><body class=tn-ui>
<button id=open>Проверить запись</button><script src="/static/entry-dialog.js"></script>
<script type="module" src="/static/students/resume-entry-review.js"></script><script>
window.submissions=[];
const trigger=document.querySelector('#open');
trigger.onclick=()=>{
  window.busy=false;
  const modal=TalantEntryDialog.open({title:'Проверить запись',trigger,canClose:()=>!window.busy});
  modal.dialog.classList.add('ri-dialog','ri-expanded');
  const host=document.createElement('div');
  modal.body.append(host);
  TalantResumeEntryReview.open({host,...window.match,dictionary:[['Python'],['SQL']],
    requestId:'19ed07ed-f8b1-4bff-bb1a-af57463eadbd',onCancel:modal.close,onSaved:modal.close,
    onBusyChange:value=>window.busy=value,onBioConflict:value=>window.latestBio=value,save:payload=>{
      submissions.push(payload);
      return new Promise((resolve,reject)=>{window.succeed=resolve;window.fail=reject});
    }});
};
</script></body></html>"""


def mount(page, kind, values, bio="", passages=None):
    page.evaluate(
        "(match)=>window.match=match",
        {"entry": {"kind": kind, "sourceText": "Строка из резюме <em>Әлия</em>", "fields": values, "passages": passages}, "currentBio": bio},
    )
    page.get_by_role("button", name="Проверить запись").click()
    dialog = page.get_by_role("dialog")
    expect(dialog.locator("summary")).to_have_text("Фрагмент резюме")
    assert dialog.locator(".ri-entry-source p").text_content() == "Строка из резюме <em>Әлия</em>"
    return dialog


def check(page, out, engine, width):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def serve(route):
        path = urlsplit(route.request.url).path
        if path.startswith("/static/"):
            rel = path.removeprefix("/static/")
            directory = ROOT / ("students/static" if rel.startswith("students/") else "static")
            if rel.endswith((".mjs", ".js")):
                route.fulfill(path=directory / rel, content_type="text/javascript")
            else:
                route.fulfill(path=directory / rel)
        else:
            route.fulfill(body=HARNESS, content_type="text/html")

    page.route("**/*", serve)
    page.goto("https://review.test/")
    dialog = mount(page, "project", {"title": "Сайт для студентов", "skills": ["Python"], "status": "done", "started_on": "2024-12", "ended_on": "2025-02"})
    expect(dialog.get_by_label("Название", exact=False).first).to_be_focused()
    dialog.get_by_label("Название", exact=False).first.fill("Портфолио ШЦТ")
    dialog.get_by_label("Описание проекта и личного вклада").fill("Разработала интеграцию с университетом.")
    dialog.get_by_label("Внешняя ссылка").fill("data:invalid")
    save = dialog.get_by_role("button", name="Добавить проект")
    save.click()
    expect(dialog.get_by_label("Внешняя ссылка")).to_be_focused()
    dialog.get_by_label("Внешняя ссылка").fill("https://example.org/student")
    dialog.get_by_role("button", name="Убрать навык «Python»").click()
    dialog.get_by_label("Связанные навыки").fill("SQL")
    expect(dialog.locator("[name=started_on_month]")).to_have_value("12")
    end_year = dialog.locator("[name=ended_on_year]")
    end_year.select_option("2024")
    save.click()
    expect(dialog.locator("[name=ended_on_month]")).to_have_attribute("aria-invalid", "true")
    end_year.select_option("2025")
    save.click()
    expect(dialog.locator("form")).to_have_attribute("aria-busy", "true")
    expect(dialog.get_by_role("button", name="Отмена")).to_be_disabled()
    page.keyboard.press("Escape")
    expect(dialog).to_be_visible()
    first = page.evaluate("submissions.at(-1)")
    assert first["entry"] == {
        "kind": "project", "title": "Портфолио ШЦТ", "description": "Разработала интеграцию с университетом.",
        "skills": ["SQL"], "status": "done", "external_url": "https://example.org/student",
        "started_on": "2024-12", "ended_on": "2025-02",
    }
    page.evaluate("fail(new Error('network failed'))")
    expect(dialog.get_by_role("alert")).to_contain_text("Ваши правки здесь")
    save.click()
    assert page.evaluate("submissions.at(-1)") == first
    page.evaluate("succeed({id:'project'})")
    expect(dialog).not_to_be_visible()

    dialog = mount(page, "certificate", {"title": "Курс SQL", "issuer": "", "issued_on": "2025-02-17"})
    save = dialog.get_by_role("button", name="Добавить сертификат")
    save.click()
    issuer = dialog.get_by_label("Организация, выдавшая сертификат", exact=False)
    expect(issuer).to_be_focused()
    expect(issuer).to_have_attribute("aria-invalid", "true")
    issuer.fill("Нархоз")
    dialog.locator("[name=expires_on_month]").select_option("05")
    save.click()
    expect(dialog.locator("[name=expires_on_year]")).to_be_focused()
    dialog.locator("[name=expires_on_year]").select_option("2028")
    page.screenshot(path=out / f"{engine}-{width}.png", animations="disabled")
    save.click()
    assert page.evaluate("submissions.at(-1).entry") == {
        "kind": "certificate", "title": "Курс SQL", "issuer": "Нархоз", "issued_on": "2025-02-17",
        "skills": [], "external_url": "", "expires_on": "2028-05",
    }
    page.evaluate("succeed({id:'certificate'})")
    expect(dialog).not_to_be_visible()

    old = "Текущее описание"
    dialog = mount(page, "about", {"bio": "А" * 310}, old)
    bio = dialog.get_by_label("Предлагаемый текст", exact=False)
    expect(bio).to_have_value("А" * 310)
    expect(dialog.locator("#ri-bio-count")).to_have_text("310 / 300")
    save = dialog.get_by_role("button", name="Заменить текст")
    save.click()
    expect(bio).to_have_attribute("aria-invalid", "true")
    bio.fill("")
    save.click()
    expect(dialog.locator("#ri-entry-bio-error")).to_contain_text("Введите текст")
    bio.fill("Ищу стажировку в аналитике.")
    save.click()
    assert page.evaluate("submissions.at(-1).expected") == old
    page.evaluate("fail({code:'PT409',details:JSON.stringify({current:'Правка в другом окне'})})")
    expect(dialog.get_by_role("alert")).to_contain_text("изменился")
    expect(dialog.locator(".ri-entry-current p")).to_have_text("Правка в другом окне")
    assert page.evaluate("latestBio") == "Правка в другом окне"
    expect(bio).to_have_value("Ищу стажировку в аналитике.")
    save.click()
    assert page.evaluate("submissions.at(-1).expected") == "Правка в другом окне"
    page.evaluate("succeed({kind:'about'})")
    expect(dialog).not_to_be_visible()
    lines = ["Начало <em>длинной</em> строки. " + "А" * 301, "Әлия изучает дизайн."]
    dialog = mount(page, "about", {}, passages=lines)
    chooser = dialog.get_by_label("Фрагмент для «О себе»")
    expect(chooser).to_be_focused()
    expect(chooser).to_have_value("")
    expect(dialog.locator(".ri-entry-source")).to_be_hidden()
    chooser.select_option("0")
    expect(dialog.get_by_label("Предлагаемый текст")).to_have_value(lines[0])
    expect(dialog.locator(".ri-entry-source p")).to_have_text(lines[0])
    assert len(chooser.locator("option").nth(1).text_content()) <= 100
    chooser.select_option("1")
    expect(dialog.get_by_label("Предлагаемый текст")).to_have_value(lines[1])
    dialog.get_by_label("Предлагаемый текст").fill("Отредактированное предложение.")
    expect(dialog.get_by_role("button", name="Добавить в «О себе»")).to_be_visible()
    dialog.get_by_role("button", name="Отмена").click()
    assert page.evaluate("submissions.length") == 5
    assert not errors, errors


def main():
    with TemporaryDirectory() as out, sync_playwright() as playwright:
        for engine in (playwright.chromium, playwright.webkit):
            browser = engine.launch(channel="chrome") if engine.name == "chromium" else engine.launch()
            for width in (360, 768, 1440):
                page = browser.new_page(viewport={"width": width, "height": 800}, locale="ru-RU")
                check(page, Path(out), engine.name, width)
                page.close()
                print(engine.name, width, "project, certificate and bio review OK", flush=True)
            browser.close()


if __name__ == "__main__":
    main()
