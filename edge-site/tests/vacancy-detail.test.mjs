import assert from "node:assert/strict";
import test from "node:test";
import {renderVacancy} from "../../jobs/static/jobs/vacancy-detail.mjs";

const vacancy = {title: "Координатор", employer: "Партнёр", tasks: "Знакомиться с авторами\n\n• Писать брифы\n- Разбирать результаты", requirements: "Опыт работы с авторами",
  deadline: "2027-01-20", work_format: "remote", live: true, employer_description: "Описание из карточки компании."};

test("legacy postings use profile description, preserve list markup and skip empty sections", () => {
  const result = renderVacancy(vacancy);
  assert.match(result, /Описание из карточки компании\./);
  assert.match(result, /<ul><li>Писать брифы<\/li><li>Разбирать результаты<\/li><\/ul>/);
  assert.doesNotMatch(result, /<h2>Условия|Как откликнуться|Invalid Date/);
  assert.match(result, /Удалённо/);
});

test("vacancy-specific copy overrides employer description, with plain text escaped", () => {
  const result = renderVacancy({...vacancy, title: '<img src=x>', company_about: 'Стажировка в команде', conditions: 'A & B', skills: ['HTML <5>']});
  assert.match(result, /Стажировка в команде/);
  assert.doesNotMatch(result, /Описание из карточки компании|<img src=x>/);
  assert.match(result, /&lt;img src=x&gt;/);
  assert.match(result, /A &amp; B/);
  assert.match(result, /HTML &lt;5&gt;/);
});

test("external application is available on live postings only and inactive throughout preview", () => {
  for (const [channel, destination, url] of [
    ["telegram", "@partner_team", "https://t.me/partner_team"],
    ["email", "hr+careers@example.org", "mailto:hr%2Bcareers@example.org"],
    ["form", "https://example.org/apply", "https://example.org/apply"],
  ]) {
    const data = {...vacancy, channel, destination};
    assert.ok(renderVacancy(data).includes('href="' + url + '"'));
    assert.doesNotMatch(renderVacancy({...data, live: false}), /Откликнуться/);
    const preview = renderVacancy(data, {preview: true});
    assert.match(preview, /disabled>Откликнуться/);
    assert.ok(!preview.includes('href="' + url + '"'));
  }
  assert.doesNotMatch(renderVacancy({...vacancy, channel: "form", destination: "javascript:alert(1)"}), /Откликнуться/);
});
