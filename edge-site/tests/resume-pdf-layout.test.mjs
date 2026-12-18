import test from "node:test";
import assert from "node:assert/strict";
import {prepareEntryStreams} from "../../students/static/students/resume-extract.mjs";

const line = (text, fontSize, page, y) => ({text, fontSize, page, horizontal: true, box: {y}});

test("PDF heading levels use actual font size, across pages and across columns", () => {
  const section = line("Студенческие проекты", 14, 1, .1);
  const title = line("Атлас", 11.5, 1, .15);
  const body = line("• Подготовила отчёт для студенческой лаборатории и показала результаты участникам.", 10.5, 1, .2);
  const next = line("Семинары и выступления", 14, 2, .1);
  const sidebar = line("Контакты", 11.5, 1, .15);
  prepareEntryStreams([[section, title, body, next], [sidebar]]);
  assert.ok(section.sectionHeading && next.sectionHeading);
  assert.ok(title.heading && sidebar.heading);
  assert.ok(!title.sectionHeading && !body.heading);
});

test("repeated page footers do not extend project highlights; unique bottom lines survive", () => {
  const detail = line("Выпустили первую версию.", 10, 1, .94);
  const folio = n => line("Портфолио студента | " + n + " из 2", 8, n, .965);
  assert.deepEqual(prepareEntryStreams([[detail, folio(1), folio(2)]])[0], [detail]);
  assert.equal(prepareEntryStreams([[folio(1)]])[0].length, 1);
});
