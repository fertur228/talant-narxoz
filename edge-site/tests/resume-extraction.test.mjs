import assert from 'node:assert/strict';
import test from 'node:test';
import {findMatches, makeSkillIndex, profileContact} from '../../students/static/students/resume-matches.mjs';

const index = makeSkillIndex([
  ['Python (computer programming)'], ['C'], ['C++'], ['C#'], ['SQL'], ['SQL Server'],
  ['дизайн интерфейсов', 'продуктовый дизайн'], ['PostgreSQL', 'Postgres'],
]);
const values = (text, kind) => findMatches(text, index).filter(hit => hit.kind === kind).map(hit => hit.value);

test('labeled contact handles and regional skill spellings retain exact source spans', () => {
  const text = 'Гитхаб: @portfolio-student | ТГ — aruzhan_cv | LinkedIn: /in/aruzhan-test';
  const matches = findMatches(text, index).filter(hit => hit.kind === 'contact');
  assert.deepEqual(matches.map(hit => text.slice(hit.start, hit.end)), ['@portfolio-student','aruzhan_cv','/in/aruzhan-test']);
  assert.deepEqual(matches.map(hit => hit.value), ['https://github.com/portfolio-student','https://t.me/aruzhan_cv','https://www.linkedin.com/in/aruzhan-test/']);
  assert.deepEqual(values('GitHub Actions · Telegram боты · LinkedIn: Айжан Серикова', 'contact'), []);
  assert.deepEqual(values('GitHub: student/project · my-tg@example.org · Telegram: learned to build bots', 'contact'), ['my-tg@example.org']);
  assert.deepEqual(values('A/B‑тестирование, контент маркетинг, өнімді басқару, RESTful API', 'skill'),
    ['A/B-тестирование','контент-маркетинг','управление продуктом','REST API']);
});

test('skills preserve punctuation, aliases, boundaries, and the longest catalogue match', () => {
  assert.deepEqual(values('Python, C++, C#, C, труд с продуктовым дизайном, Postgres, SQL Server, NoSQL.', 'skill'),
    ['Python (computer programming)', 'C++', 'C#', 'C', 'PostgreSQL', 'SQL Server']);
  assert.deepEqual(values('ПРОДУКТОВЫЙ  ДИЗАЙН, JS, .NET', 'skill'), ['дизайн интерфейсов', 'JavaScript', '.NET']);
  assert.deepEqual(values('https://example.org/Python?q=SQL https://github.com/test/JavaScript', 'skill'), []);
});

test('ambiguous aliases are skipped and exact canonical names take precedence', () => {
  const rows = [['Системный анализ','СА'],['Сетевой анализ','СА']];
  assert.deepEqual(findMatches('СА',makeSkillIndex(rows)),[]);
  assert.equal(findMatches('СА',makeSkillIndex([['СА'],...rows]))[0].value,'СА');
});

test('contacts are only explicit profile links or a labeled Telegram handle', () => {
  assert.deepEqual(values('github.com/alex-20, linkedin.com/in/aliya/?trk=cv и Телеграм: @aliya_test; @unknown1.', 'contact'), [
    'https://github.com/alex-20', 'https://www.linkedin.com/in/aliya/', 'https://t.me/aliya_test',
  ]);
  assert.deepEqual(values('kz.linkedin.com/in/aliya-z/ t.me/abc', 'contact'), ['https://www.linkedin.com/in/aliya-z/', 'https://t.me/abc']);
  assert.deepEqual(values('notgithub.com/narxoz user@github.com/a https://evil.test/github.com/a', 'contact'), []);
  for (const url of ['https://github.com/example/repo','https://github.com/settings','https://github.com.evil.test/a',
    'https://github.com@example.org/a','https://example.org@github.com/a','https://t.me/+invite','https://t.me/share','https://t.me/group/15',
    'https://linkedin.com/company/narxoz','https://linkedin.com/in/alex/jobs','javascript:alert(1)']) {
    assert.equal(profileContact(url),null,url);
  }
});

test('email and phone preserve source offsets, including printed typographic separators', () => {
  const text = 'Контакты · aliya+cv@Example.KZ | Моб.: +7 (701) 123‑45‑67. Telegram: @aliya_test.';
  const hits = findMatches(text, index).filter(hit => hit.kind === 'contact');
  assert.deepEqual(hits.map(hit => [hit.field, hit.value, text.slice(hit.start, hit.end)]), [
    ['contact_email', 'aliya+cv@Example.KZ', 'aliya+cv@Example.KZ'],
    ['phone', '+7 (701) 123-45-67', '+7 (701) 123‑45‑67'],
    ['telegram', 'https://t.me/aliya_test', '@aliya_test'],
  ]);
  assert.deepEqual(values('Телефон нөмірі: 555 12 34', 'contact'), ['555 12 34']);
  assert.deepEqual(values('(202) 555-0181', 'contact'), ['(202) 555-0181']);
  assert.deepEqual(values('Python@sql.org', 'skill'), []);
  assert.deepEqual(values('first@example.org / second@example.org | +44 20 7946 0123; +1 202 555 0181', 'contact'),
    ['first@example.org', 'second@example.org', '+44 20 7946 0123', '+1 202 555 0181']);
});

test('date ranges, identifiers, web addresses and malformed contacts do not become suggestions', () => {
  for (const text of ['ИИН 123456789012', 'Credential ID: 123-456-7890', '2020–2023', '2005-12-16',
    'Issued: 22.11.2026', '2020-01-01 – 2022-01-01', '70000 – 120000 KZT', 'https://example.org/x@acme.test',
    'https://example.org/+77011234567', 'foo..abc@example.org', 'bad@-example.org', 'foo@example.org..kz', 'user@github.com/a']) {
    assert.deepEqual(values(text, 'contact'), [], text);
  }
});

test('mail and telephone annotations import only a single validated address or number', () => {
  assert.equal(profileContact('mailto:first%2Bcv@example.org?subject=Application').value, 'first+cv@example.org');
  assert.equal(profileContact('tel:%2B7-701-123-45-67').value, '+7-701-123-45-67');
  for (const url of ['mailto:a@b', 'mailto:a@example.org,b@example.org', 'mailto:user%0d%0a@example.org',
    'mailto:user%250d@example.org', 'tel:+123', 'tel:+7-701-123-45-67;ext=42']) assert.equal(profileContact(url), null, url);
});
