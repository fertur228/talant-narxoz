import test from "node:test";
import assert from "node:assert/strict";
import {extractEntries, manualEntry} from "../../students/static/students/resume-entries.mjs";
import {wordPreview} from "../../students/static/students/resume-word.mjs";

const preview = (blocks, skills = []) => wordPreview(blocks.map(block =>
  typeof block === "string" ? {text:block} : block), skills);

test("titles, whole paragraph ranges, issuer, dates and skills from the original section", () => {
  const result = preview([
    "О себе", "Делаю удобные сервисы.",
    "Проекты", {text:"Карта кампуса", heading:true}, "Разработала поиск аудиторий на Python.",
    "Статус: Завершён", {text:"Сайт", links:[{start:0,end:4,url:"https://example.org/map"}]},
    {text:"Личный бюджет", strong:true}, "Собрала отчёт о расходах.", "В работе",
    "Сертификаты", "Основы аналитики", "Организация: Narxoz University", "Дата выдачи: 14.03.2025",
    "Python for Everybody — Coursera, 2025", "The Art of Analytics", "IBM", "Навыки", "SQL",
  ], [["Python (computer programming)"],["SQL"]]);
  assert.deepEqual(result.entries.map(e => e.kind), ["about","project","project","certificate","certificate","certificate"]);
  const [about, map, budget, analytics, python, ibm] = result.entries;
  assert.equal(about.fields.bio, "Делаю удобные сервисы.");
  assert.equal(map.fields.title, "Карта кампуса");
  assert.deepEqual(map.fields.skills, ["Python (computer programming)"]);
  assert.equal(map.fields.external_url,"https://example.org/map");
  assert.equal(map.fields.status,"done");
  assert.equal(budget.fields.status,"active");
  assert.equal(analytics.fields.issuer,"Narxoz University");
  assert.equal(analytics.fields.issued_on,"2025-03-14");
  assert.equal(python.fields.issuer,"Coursera");
  assert.equal(python.fields.issued_on,"");
  assert.equal(ibm.fields.issuer,"IBM");
  const paragraphs = result.pages[0].paragraphs;
  assert.equal(paragraphs.find(p => p.text === "Статус: Завершён").entryId, map.id);
  assert.equal(paragraphs.at(-1).entryId, undefined);
});

test("summary requires a section, preserves long contents and stops at other headings", () => {
  const bio = "Адамдарға ыңғайлы интерфейстер әзірлеймін. ".repeat(9).trim();
  const result = preview(["Резюме", "Я работала в проекте с сертификатами.", "Мен туралы", bio,
    "Жұмыс тәжірибесі", "Выпускник", "Professional summary: I analyse data.", "Skills: SQL"]);
  assert.deepEqual(result.entries.map(e => e.fields.bio), [bio, "I analyse data."]);
  assert.ok(bio.length > 300);
});

test("Word hard line breaks, explicit labels, valid dates and continuation", () => {
  const result = preview([
    "Жоба: Talant\nМенің үлесім\nСтатус: Аяқталды",
    "Certificate: Data Analysis", "Issued by: ACME", "Issued: 31.02.2025", "Expires: 09.03.2026",
    "Сертификат: Талдау", "Берген ұйым: Нархоз", "Берілген күні: 9 сәуір 2025",
    "About me", ...Array(38).fill("Я анализирую данные."),
    "Education", "School",
  ]);
  assert.deepEqual(result.entries.map(e => e.kind), ["project","certificate","certificate","about"]);
  assert.equal(result.entries[0].fields.status,"done");
  assert.equal(result.entries[1].fields.issued_on,"");
  assert.equal(result.entries[2].fields.issued_on,"2025-04-09");
  assert.equal(result.pages[1].paragraphs[0].entryId,result.entries[3].id);
});

test("plain text mentions, generic résumé title and profile-host URLs do not create records", () => {
  assert.deepEqual(preview(["Резюме", "Worked on projects at Narxoz.", "I took a course on certificates.",
    "github.com/someone", "Делаю проекты в команде.", "Сертификат скоро истекает."]).entries, []);
});

test("manual bio passages retain actual source text only when no bio section was found", () => {
  assert.deepEqual(preview(["Аружан", "Создаю карты и визуализации."]).passages,
    ["Аружан", "Создаю карты и визуализации."]);
  assert.deepEqual(preview(["About me", "I build maps."]).passages, []);
  assert.deepEqual(preview([" "]).passages, []);
  assert.equal(preview(Array(2001).fill("Учусь")).passages.length, 2000);
});

test("a LinkedIn link caption does not turn the following paragraphs into a biography", () => {
  const caption = "Профессиональный профиль";
  const result = preview([{text:caption, links:[{start:0,end:caption.length,url:"https://www.linkedin.com/in/example"}]},
    "Создаю цифровые сервисы для студентов.", "Навыки", "SQL"]);
  assert.ok(result.entries.every(entry => entry.kind !== "about"));
  assert.ok(result.passages.includes("Создаю цифровые сервисы для студентов."));
});

test("compound project section keeps role, bullets, wrapped text and a link with its title", () => {
  let y = 0;
  const line = (text, fontSize = 10, extra = {}) => {
    y += .014;
    return {text, fontSize, page:1, box:{y, height:.012}, ...extra};
  };
  const rows = [
    line("Профессиональный опыт", 14, {sectionHeading:true}),
    line("Компания", 11, {heading:true}), line("Project manager | 2024"), line("Успешный запуск."),
    line("Исследовательские и технологические проекты", 14, {sectionHeading:true}),
    line("Лабораторный атлас", 11, {heading:true}), line("Координатор | 2025"),
    line("\uF0B7 Провела интервью со студентами", 10, {skills:["UX research"]}), line("разных факультетов."),
    line("Система учёта", 11, {heading:true}), line("Облачная платформа | 2024"),
    line("• Завершён"), line("Продукт: Демо", 10, {urls:["https://example.org/demo"]}),
    line("Коммуникации", 14, {sectionHeading:true}), line("Студенческая редакция", 11, {heading:true}),
    line("Написание и редактирование статей"), line("Развивала канал о студенческой жизни."),
    line("Дневник студента", 11, {heading:true}), line("Независимый контентный проект | 2025"),
    line("Собрала истории о поступлении."), line("Следующая должность", 11, {heading:true}),
    line("Менеджер проектов | 2024"), line("Сопровождала проекты студентов."),
  ];
  const result = extractEntries([rows]);
  assert.deepEqual(result.map(e => e.fields.title), ["Лабораторный атлас","Система учёта","Дневник студента"]);
  assert.match(result[0].fields.description, /• Провела интервью со студентами разных факультетов\./u);
  assert.deepEqual(result[0].fields.skills, ["UX research"]);
  assert.equal(result[1].fields.external_url, "https://example.org/demo");
  assert.equal(result[1].fields.status, "done");
  assert.equal(rows[7].entryId, result[0].id);
  assert.equal(rows[13].entryId, undefined);
  assert.equal(rows.at(-1).entryId, undefined);
});

test("plain role and publication year after a project title stay in one editable record", () => {
  const result = preview(["Продуктовые и учебные проекты", "Учебный журнал", "Редактор | Сентябрь 2025",
    "Разработала поиск по темам.", "Словарь", "Переводчик | 2024", "Создала электронный словарь.", "Образование"]);
  assert.deepEqual(result.entries.map(entry => entry.fields.title), ["Учебный журнал","Словарь"]);
  assert.match(result.entries[1].fields.description, /Переводчик/u);
});

test("month precision for project subtitles, explicit limits, ongoing work, and narrative dates", () => {
  const result = preview(["Проекты",
    {text:"Кампус",heading:true}, "Исследователь | Декабрь 2025 - январь 2026",
    "Показала прототип в октябре 2025.",
    {text:"Сервис",heading:true}, "Команда | Июнь 2026 — настоящее время",
    {text:"Библиотека",heading:true}, "Дата начала: 2024-02", "Дата окончания: 05/2025",
    {text:"Study club",heading:true}, "Dates: Nov. 2024 to May 2025",
    {text:"Фестиваль",heading:true}, "Куратор | Март 2026",
    {text:"Витрина",heading:true}, "Период: март — июль 2025",
    {text:"Демо",heading:true}, "Разработала прототип в октябре 2025.",
    {text:"Импорт",heading:true}, "Начало: 2024", "Окончание: 31.02.2025",
  ]);
  assert.deepEqual(result.entries.map(e => [e.fields.title, e.fields.started_on, e.fields.ended_on]), [
    ["Кампус", "2025-12", "2026-01"], ["Сервис", "2026-06", ""],
    ["Библиотека", "2024-02", "2025-05"], ["Study club", "2024-11", "2025-05"],
    ["Фестиваль", "2026-03", ""], ["Витрина", "2025-03", "2025-07"], ["Демо", "", ""], ["Импорт", "", ""],
  ]);
});

test("certificates retain exact known days and offer optional issue and expiration months", () => {
  const result = preview(["Сертификаты", "Анализ данных", "Организация: Университет",
    "Дата выдачи: май 2024", "Дата истечения срока действия: 3 мая 2026",
    {text:"Исследования",heading:true}, "Issued by: School", "Issue date: 2024-03-17", "Valid until: Sept. 2027",
    {text:"Дизайн",heading:true}, "Issuer: Academy", "Issued: 2024", "Expires on: 2025",
    {text:"Product research — Studio, May 10, 2025",heading:true},
  ]);
  assert.deepEqual(result.entries.map(e => [e.fields.issued_on, e.fields.expires_on]), [
    ["2024-05","2026-05-03"], ["2024-03-17","2027-09"], ["",""], ["2025-05-10",""],
  ]);
});

test("LinkedIn-style credentials keep issuer, combined dates, and verification link together", () => {
  const result = preview([
    "Professional overview", "I design accessible applications.", "Work history", "Product Manager",
    "Licenses & Certifications (2)",
    {text:"Data foundations", heading:true}, "Acme Academy", "Issued Feb 2024 · Expires Feb 2027", "Credential ID AB-234",
    {text:"Show credential", links:[{start:0, end:15, url:"https://example.org/verify/234"}]},
    {text:"Experience design", heading:true}, "Design School", "Issued Sep 2023",
    "Courses", "Intro to Business", "Education", "University",
  ]);
  assert.deepEqual(result.entries.map(({kind, fields}) => [kind, fields.title || fields.bio]), [
    ["about","I design accessible applications."], ["certificate","Data foundations"], ["certificate","Experience design"],
  ]);
  const [_, course, other] = result.entries.map(e => e.fields);
  assert.deepEqual([course.issuer, course.issued_on, course.expires_on, course.external_url],
    ["Acme Academy", "2024-02", "2027-02", "https://example.org/verify/234"]);
  assert.equal(other.issuer, "Design School");
});

test("KZ bilingual portfolio, numbered headings and HH role boundaries", () => {
  const result = preview([
    "1) Өзім туралы қысқаша", "Деректермен жұмыс істеймін.", "Курстар", "Python негіздері",
    "Жобалар / Projects", "• Қала картасы", "Сипаттама: Карта қолданбасын әзірледім.",
    "• Су есебі", "Сипаттамасы: Су көлемін есептейді.", "Жұмыс тәжірибесі", "Бағдарламашы",
    "Электронные сертификаты", "Архитектура ПО", "Кем выдан — Школа",
    "Повышение квалификации, курсы", "Обычный курс", "Опыт работы — 3 года 8 месяцев", "Тестировщик",
  ]);
  assert.deepEqual(result.entries.map(({kind,fields}) => [kind, fields.title || fields.bio]), [
    ["about","Деректермен жұмыс істеймін."], ["project","Қала картасы"], ["project","Су есебі"], ["certificate","Архитектура ПО"],
  ]);
  assert.equal(result.entries[2].fields.description, "Су көлемін есептейді.");
  assert.equal(result.entries[3].fields.issuer, "Школа");
});

test("explicit structured evidence allows standalone records and skips courses and employer lines", () => {
  const result = preview([
    "Образование", "University", "Курсы", {text:"Agile foundations", heading:true}, "Business school",
    "Work history", {text:"Acme",heading:true}, "Менеджер проектов", "Работал с сертификатами.",
    "Project name: Atlas", "Role: Developer", "Start date: Oct 2023", "Education",
    "Портфолио: https://example.org/portfolio", "Люблю решать задачи.",
    {text:"Data literacy",heading:true}, "Awarded by: School", "Issued Apr 2023", "Credential ID X-102",
    {text:"Обычный курс",heading:true}, "Education",
    "Название сертификата: Компьютерная графика", "Выдан: Школа", "Дата выдачи: март 2024",
  ]);
  assert.deepEqual(result.entries.map(({kind,fields}) => [kind, fields.title]), [
    ["project","Atlas"], ["certificate","Data literacy"], ["certificate","Компьютерная графика"],
  ]);
  assert.equal(result.entries[0].fields.started_on, "2023-10");
  assert.equal(result.entries[1].fields.issued_on, "2023-04");
});

test("manual range yields one editable draft and keeps the original source without altering input", () => {
  const source = [{text:"Проекты"}, {text:"Проект: Планировщик"}, {text:"Вклад: Настроил отчёт.", skills:["SQL"]},
    {text:"Период: июнь 2024 — май 2025"}, {text:"Репозиторий", urls:["https://example.org/repo"]}];
  const record = manualEntry("project", source, "selection-7");
  assert.equal(record.id, "selection-7");
  assert.deepEqual([record.fields.title, record.fields.started_on, record.fields.ended_on, record.fields.description],
    ["Планировщик","2024-06","2025-05","Настроил отчёт."]);
  assert.deepEqual(record.fields.skills,["SQL"]);
  assert.equal(record.fields.external_url,"https://example.org/repo");
  assert.equal(record.sourceText,source.map(row=>row.text).join("\n"));
  assert.ok(source.every(row=>!row.entryId));
  const cert = manualEntry("certificate", ["Статистика", "Issued by: Академия", "Issued Jan 2025"]);
  assert.deepEqual([cert.fields.title,cert.fields.issuer,cert.fields.issued_on],["Статистика","Академия","2025-01"]);
  assert.equal(manualEntry("certificate", ["   "]), null);
  assert.equal(manualEntry("about", ["Обучаю статистике."]).fields.bio, "Обучаю статистике.");
});

test("separate form cells stay one field and both original rows highlight", () => {
  const rows = ["Project title", "Study Atlas", "Description", "Built a campus guide.", "Start date", "Mar 2025",
    "Certificate name", "Analytics", "Issuing organization", "Academy", "Issue date", "Sep 2024", "Skills", "SQL"].map(text => ({text}));
  const [project, cert] = extractEntries([rows]);
  assert.deepEqual([project.fields.title, project.fields.description, project.fields.started_on],
    ["Study Atlas","Built a campus guide.","2025-03"]);
  assert.deepEqual([cert.fields.title, cert.fields.issuer, cert.fields.issued_on], ["Analytics","Academy","2024-09"]);
  assert.equal(project.sourceText, rows.slice(0,6).map(r => r.text).join("\n"));
  assert.ok(rows.slice(0,6).every(row => row.entryId === project.id));
  assert.ok(rows.slice(6,12).every(row => row.entryId === cert.id));
  assert.equal(rows[13].entryId, undefined);
});
