// Suggestions from a forwarded advert. Keep the partner’s wording in the text
// fields and leave uncertain facts for the editor to fill.
export const suggestionFields = {
  title: "Должность", employer: "Работодатель", kind: "Тип предложения",
  intro: "О роли", company_about: "О компании", tasks: "Задачи", requirements: "Требования",
  employment: "Занятость", work_format: "Формат", city: "Город", salary: "Оплата",
  conditions: "Условия", application_notes: "Как откликнуться", channel: "Способ отклика", destination: "Адрес для отклика",
};

const limits = {title:180, employer:150, intro:1200, company_about:2000, tasks:6000, requirements:6000,
  conditions:4000, application_notes:2000, city:100, salary:100, destination:500};
const sectionLabels = [
  ["tasks", /^(?:задачи|обязанности|что (?:предстоит|нужно) делать|чем предстоит заниматься|responsibilities|what you(?:’|')ll do|your role)$/iu],
  ["requirements", /^(?:требования|кого ищем|наш кандидат|что важно|requirements|qualifications|what you bring|who you are)$/iu],
  ["company_about", /^(?:о (?:компании|нас)|about (?:us|the company))$/iu],
  ["intro", /^(?:о (?:роли|вакансии)|about the role|role overview)$/iu],
  ["conditions", /^(?:условия(?: работы)?|что (?:мы )?предлагаем|график(?: работы)?|бонусы|benefits|schedule|perks)$/iu],
  ["salary", /^(?:доход|зарплата|оклад|оплата|compensation|salary|pay)$/iu],
  ["location", /^(?:локация|формат(?: работы)?|занятость|location|work (?:format|arrangement)|employment)$/iu],
  ["city", /^(?:город|city)$/iu],
  ["employer", /^(?:компания|работодатель|company|employer)$/iu],
  ["application_notes", /^(?:отклик(?:нуться)?|отклики|как откликнуться|для отклика|контакт для отклика|apply|apply here|how to apply|application)$/iu],
];
const citySuffix = /\s+in\s+([\p{Lu}][\p{L}\p{M}'’-]*(?:\s+[\p{Lu}][\p{L}\p{M}'’-]*){0,2})$/u;
const layoutIcon = /^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u;
const trimIcon = line => line.trim().replace(layoutIcon, "").trim();
const privateNote = /(?:^|\s)(?:йо[,! ]+как ты|привет[,! ]+как дела|(?:можешь.{0,25})?(?:закин(?:ь|уть|ешь)|ски(?:нь|нуть)|перешл[её]шь|репост(?:ни|нуть))\s|перешли (?:это|вакансии|в чат)|(?:please )?forward (?:this|it) to|please share (?:this|it) (?:in|with)|если от тебя кандидат|\d+\s*\$\s+с меня|с меня и должок)/iu;

function advertLines(lines) {
  const result = [];
  for (const raw of lines) {
    const note = privateNote.exec(raw);
    if (!note) { result.push(raw); continue; }
    if (note.index > 0) result.push(raw.slice(0, note.index).replace(/\s+[—–|·-]\s*$/u, "").trimEnd());
    break;
  }
  return result;
}

function headline(line) {
  const text = trimIcon(line).replace(/^#{1,3}\s+/u,"");
  if (!text || text.length > 205) return null;
  const hiring = /^(.{1,95}?)\s+(?:is hiring|is looking for|нанимает|ищет)\s+(?:(?:a|an)\s+)?(.+)$/iu.exec(text);
  const named = /^(?:вакансия|должность|job title|vacancy|position)\s*[:—–-]\s*(.+)$/iu.exec(text);
  if (!hiring && !named) return null;
  if (hiring && /^(?:мы|we|работодатель|компания)$/iu.test(hiring[1])) return null;
  let title = (hiring?.[2] || named[1]).trim();
  const location = hiring && citySuffix.exec(title);
  if (location) title = title.slice(0, location.index);
  return {title, ...(hiring && {employer:hiring[1].trim()}), ...(location && {city:location[1]})};
}

function labeled(line) {
  const label = /^([^:]{1,44})(?::\s*(.*))?$/u.exec(trimIcon(line));
  if (!label) return null;
  const key = sectionLabels.find(([, pattern]) => pattern.test(label[1].trim()))?.[0];
  return key ? {key, text: label[2] || ""} : null;
}

function linkOnly(text) {
  return /^\[[^\]]+\]\(https?:\/\/[^\s]+\)$/iu.test(text)
    || (/^(?:https?:\/\/|t\.me\/|@[a-z]|[\w.%+-]+@)/iu.test(text) && !/\s/u.test(text));
}

function applicationLink(text) {
  return linkOnly(text) && (
    /^(?:@|[\w.%+-]+@)|(?:https?:\/\/)?(?:t\.me\/|telegram\.me\/|forms\.gle\/|docs\.google\.com\/forms\/)/iu.test(text)
    || /^\[(?:отклик|заполнить|анкета|форма|apply|application)/iu.test(text)
  );
}

function applyTargets(text) {
  const unique = new Map();
  const pattern = /https?:\/\/[^\s<>()\[\]"']+|(?<![\w./])t\.me\/[a-z][a-z\d_]{3,31}(?!\w)|(?<![\w.+-])[\w.%+-]+@[\w.-]+\.[a-z]{2,}|(?<![\w.@/])@[a-z][a-z\d_]{3,31}(?!\w)/giu;
  for (const token of text.matchAll(pattern)) {
    const value = token[0].replace(/[.,;!?»]+$/u,"").replace(/^t\.me\//iu, "https://t.me/");
    if (value.startsWith("@")) { unique.set("tg:" + value.slice(1).toLowerCase(), {channel:"telegram", destination:value}); continue; }
    if (!/^https?:/i.test(value)) { unique.set(value, {channel:"email", destination:value}); continue; }
    let url;
    try { url = new URL(value); } catch { continue; }
    if (url.username || url.password) continue;
    const telegram = /^(?:t\.me|telegram\.me)$/i.test(url.hostname);
    if (telegram && !/^\/[a-z][a-z\d_]{3,31}\/?$/iu.test(url.pathname)) continue;
    const destination = telegram ? "https://t.me" + url.pathname.replace(/\/$/u,"") : value;
    unique.set(telegram ? "tg:" + url.pathname.slice(1).replace(/\/$/u, "").toLowerCase() : destination,
      {channel:telegram ? "telegram" : "form", destination});
  }
  return unique;
}

function arrangements(text, values) {
  // Work format filters describe the current opening. Keep plans and
  // preferences in the original conditions for the student to read.
  const now = text.split(/(?:[.!?]\s|\b(?:later|eventually|afterwards)\b|(?:с перспективой|в дальнейшем|затем|в будущем))/iu)[0];
  if (/part[ -]time|частичн(?:ая|ую|ой) (?:занятость|ставк)|^частичная$|неполный (?:рабочий )?день/iu.test(now)) values.employment ||= "part";
  else if (/full[ -]time|полн(?:ая|ую|ой) (?:занятость|ставк)|^полная$|полный (?:рабочий )?день/iu.test(now)) values.employment ||= "full";
  if (/hybrid|гибрид/iu.test(now)) values.work_format ||= "hybrid";
  else if (/remote|удал[её]н|дистанционн/iu.test(now)) values.work_format ||= "remote";
  else if (/in[ -]person|on[ -]site|офис/iu.test(now)) values.work_format ||= "office";
  const city = /^([\p{L}][\p{L} '-]{1,45})\s*[·|]/u.exec(text)?.[1]?.trim();
  if (city && !/remote|part.time|full.time|office|hybrid|удал[её]н|занятост|гибрид|офис/iu.test(city)) values.city ||= city;
}

function readBlock(header, lines) {
  const values = {...header}, targets = new Map();
  let section = "", waitingForValue = false, applicationClosed = false, blank = false, omitted = false;
  function add(key, value) {
    if (value) values[key] = values[key] ? values[key] + (blank ? "\n\n" : "\n") + value : value;
    blank = false;
  }
  function pay(text) {
    const [base, extras] = text.split(/\s+(?:\+|·)\s+(.+)/u);
    if (base && base.length <= limits.salary && !values.salary) {
      values.salary = base;
      if (extras) add("conditions", extras);
    } else add("conditions", text);
  }
  function application(text) {
    const found = applyTargets(text);
    for (const [key, target] of found) targets.set(key, target);
    // Drop link-only rows, including the [url](url) format used in forwarded posts.
    if (found.size) applicationClosed = true;
    if (text && !linkOnly(text)) add("application_notes", text);
  }
  for (const raw of advertLines(lines)) {
    if (!raw.trim()) { blank = true; continue; }
    const text = trimIcon(raw);
    if (!text) continue;
    const label = labeled(text);
    const applyLead = /^(?:apply (?:directly|now|via|through|by|to|at|using)|для отклика|откликайтесь|отправьте (?:резюме|портфолио)|заполните (?:анкету|форму))/iu.test(text);
    if (applicationClosed && !label && !applyLead && !linkOnly(text)) continue;
    let key = label?.key, content = label ? label.text : text;
    if (!key) {
      if (applyLead || applicationLink(text) || (section === "application_notes" && linkOnly(text))) key = "application_notes";
      else if (/^\s*[💸💰💵]/u.test(raw) || /^[$€£₸]\s?\d/u.test(text)) key = "salary";
      else if (/^\s*[📍💻]/u.test(raw) || /^(?:remote|full.time|part.time|hybrid|in.person|удал[её]нно|гибрид|офис)\s*[·|,]/iu.test(text)) key = "location";
      else if (/^(?:you[’']ll|you will|you would|your role is|вам предстоит|вы будете)/iu.test(text)) key = "tasks";
      else if (/^(?:we[’']re looking for|we are looking for|you (?:write|know|have|bring|can)|мы жд[её]м|от вас жд[её]м)/iu.test(text)) key = "requirements";
      else if (values.employer && text.toLowerCase().startsWith(values.employer.toLowerCase()+" is ")) key = "company_about";
    }
    // A new unlabelled paragraph after a recognised fact may be a private
    // comment from the forwarder. Only continue actual body text or a list.
    if (!key && !section && !values.intro) key = "intro";
    if (!key && section) {
      const prose = ["intro", "company_about", "tasks", "requirements", "conditions", "application_notes"].includes(section);
      if (waitingForValue || (prose && (!blank || /^[-•*–—]\s/u.test(content)))) key = section;
    }
    if (!key) { omitted = true; continue; }
    section = key;
    waitingForValue = !content;
    if (!content) continue;
    if (key === "application_notes") application(content);
    else if (key === "location") { arrangements(content, values); add("conditions", content); }
    else if (key === "salary") pay(content);
    else if (key === "employer" || key === "city") values[key] ||= content;
    else { if (key === "conditions") arrangements(content, values); add(key, content); }
  }
  if (targets.size === 1) Object.assign(values, [...targets.values()][0]);
  values.kind = /internship|\bintern\b|стаж[её]р|стажировк/iu.test(values.title) ? "internship" : "job";
  const oversized = [];
  for (const [key, max] of Object.entries(limits)) {
    if (values[key]?.length > max) { oversized.push(key); delete values[key]; }
  }
  return {values, oversized, omitted, ambiguousContact:targets.size > 1};
}

export function parseVacancyMessage(text) {
  const lines = String(text).replace(/\r\n?/gu,"\n").split("\n");
  const adverts = [];
  let current;
  for (const raw of lines) {
    const header = headline(raw);
    if (header) {
      current = {header, lines:[]};
      adverts.push(current);
    } else if (current) current.lines.push(raw);
  }
  if (!adverts.length) {
    const first = lines.findIndex(line => line.trim());
    if (first < 0) return [];
    const title = trimIcon(lines[first]);
    if (title.length > 150 || /[.!?;:]/u.test(title) || privateNote.test(title) ||
        lines.slice(first+1).filter(line => labeled(line)).length < 2) return [];
    adverts.push({header:{title}, lines:lines.slice(first + 1)});
  }
  return adverts.map(({header,lines:body}) => readBlock(header,body)).filter(ad => ad.values.title);
}
