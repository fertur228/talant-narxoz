import test from "node:test";
import assert from "node:assert/strict";
import {wordPreview} from "../../students/static/students/resume-word.mjs";

const parse = (texts, dictionary = []) => wordPreview(texts.map(text => typeof text === "string" ? {text} : text), dictionary);
const listed = doc => doc.items.filter(item => item.listed).map(item => item.value);

test("explicit skill sections offer unknown names with faithful punctuation, levels and source offsets", () => {
  const doc = parse(["Компетенции и инструменты", "Продвинутый уровень", "• Речевая аналитика",
    "Journey Ops (advanced), A/B++ Kit, C3.js, CX/RD", "• Речевая  аналитика", "Контакты",
    "Неизвестная компания", "Навыки: Этнография; Q# Imaging", "• Сценарное планирование", "Experience", "Product engineer"]);
  assert.deepEqual(listed(doc), ["Речевая аналитика","Journey Ops","A/B++ Kit","C3.js","CX/RD","Этнография","Q# Imaging","Сценарное планирование"]);
  const byId = new Map(doc.items.map(item => [item.id,item.value]));
  for (const line of doc.pages[0].paragraphs) {
    for (const mark of line.marks) assert.equal(line.text.slice(mark.start,mark.end).replace(/\s+/gu," "),byId.get(mark.id));
  }
});

test("aliases, URLs, course titles, narrative and dates are not proposed as separate custom skills", () => {
  const doc = parse(["Skills: CX Maps, Journey Studio (expert), https://example.org/A, name@example.org, 05/2025",
    "Education", "Data Studio", "Technical skills", "I developed a product", "Prose fragment",
    "Projects", "Budget IT", "Дағдылар: Зерттеу картасы; SQL", "Japanese courses"],
    [["Customer experience mapping","CX Maps"],["SQL"]]);
  assert.deepEqual(listed(doc),["Journey Studio","Зерттеу картасы"]);
  assert.equal(doc.items.filter(item=>item.value==="Customer experience mapping").length,1);
});

test("unknown technologies are offered on the project that explicitly lists them", () => {
  const doc = parse(["Проекты","Навигация", "Технологии: Kiosk Flow; AtlasKit; Python", "Описание: Создала приложение.",
    "Сертификаты","Основы навигации","Выдан: ШЦТ"]);
  assert.deepEqual(new Set(doc.entries[0].fields.skills),new Set(["Kiosk Flow","AtlasKit","Python"]));
  assert.deepEqual(doc.entries[1].fields.skills,[]);
});

test("named tools linked with a conjunction remain distinct and keep their coordinates", () => {
  const doc = parse(["Tools: Pocket Studio и Orbit Analytics, OAuth 2.0, Управление рисками и аудит"]);
  assert.deepEqual(listed(doc), ["Pocket Studio","Orbit Analytics","OAuth 2.0","Управление рисками и аудит"]);
  const row = doc.pages[0].paragraphs[0];
  assert.deepEqual(row.marks.map(hit=>row.text.slice(hit.start,hit.end)), listed(doc));
});
