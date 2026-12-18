// Require a project section, explicit label, or a titled case whose subtitle
// identifies it as a project. A mention in running prose is insufficient.
const sectionPatterns = [
  ["about", /^(?:о себе|обо мне|обо мне кратко|кратко обо мне|профиль|профессиональн(?:ое резюме|ый профиль)|about me|personal (?:statement|profile)|professional (?:profile|summary)|profile|summary|өзім туралы|мен туралы|кәсіби профиль)$/iu],
  ["project", /^(?:(?:[а-яё-]+(?:ые|ие|ый|ий|ой)|пет|веб|it|и)[\s-]+){0,6}проекты?$|^(?:(?:selected|relevant|notable|key|featured|recent|independent|side|open-source|academic|personal|technical|technology|product|engineering|marketing|student|research|portfolio|and|&)[\s-]+){0,6}projects?$|^(?:(?:жеке|оқу|ғылыми)\s+)?жоба(?:лар|ларым)?$/iu],
  ["certificate", /^(?:сертификат(?:ы|тар)?|сертификаци[ия]|лицензии и сертификаты|сертификаты и лицензии|курсы и сертификаты|сертификаты и курсы|certificates?|certifications?|licen[cs]es? (?:&|and) certifications?|courses and certificates|куәлік(?:тер)?|сертификаттар мен лицензиялар)$/iu],
];
// Short section names found in professional profiles, university portfolios and
// exports from job boards. Match the entire heading; “took a course” in a job
// description is not a license, and “portfolio manager” is an occupation.
const sectionNames = new Map(Object.entries({
  about: ["краткая информация обо мне", "о кандидате", "карьерный профиль", "обо мне в двух словах",
    "краткое описание", "professional overview", "executive summary", "career summary", "career profile",
    "summary of qualifications", "about", "personal introduction", "мен жайлы", "өзім жайлы",
    "өзім туралы қысқаша", "қысқаша мәлімет", "қысқаша сипаттама"],
  project: ["портфолио", "портфолио проектов", "проектная деятельность", "опыт проектной работы",
    "проектный опыт", "кейсы и проекты", "проекты и кейсы", "портфолио работ", "участие в проектах",
    "мой проект", "мои проекты", "проектная работа", "portfolio", "selected work", "selected works",
    "project portfolio", "project experience", "project highlights", "portfolio highlights", "case studies",
    "кейсы из портфолио", "курсовые и дипломные работы", "жобалық тәжірибе", "жобалық жұмыс",
    "жобаларым", "жобалар портфолиосы", "таңдаулы жобалар", "негізгі жобалар", "кәсіби жобалар", "жобалар мен кейстер"],
  certificate: ["электронные сертификаты", "профессиональная сертификация", "профессиональные сертификаты",
    "допуски и сертификаты", "удостоверения и сертификаты", "сертификаты и удостоверения",
    "сертификаты об обучении", "лицензии и сертификации", "сертификация и лицензии", "мои сертификаты",
    "professional certifications", "professional certificates", "professional credentials", "credentials",
    "certifications and licenses", "licenses and certificates", "licences and certificates",
    "сертификаттарым", "кәсіби сертификаттар", "лицензиялар мен сертификаттар", "куәліктер мен сертификаттар"],
}).flatMap(([kind, names]) => names.map(name => [name, kind])));
const otherSection = /^(?:опыт(?: работы)?(?:\s*[—–-]\s*\d+.*)?|карьера|желаемая должность(?: и зарплата)?|(?:трудовой|профессиональный) опыт|образование(?: и достижения)?|обо мне|о себе|биография|языки|интересы|контакт(?:ы|ная информация)|рекомендации|публикации|награды|достижения|хобби|волонт[её]рство|дополнительная информация|(?:ключевые|профессиональные|технические) навыки|навыки|компетенции(?: и инструменты)?|дополнительно|личные данные|профессия|курсы|повышение квалификации(?:,? курсы)?|экзамены|тесты|повышение квалификации и курсы|высшее образование|среднее специальное образование|courses(?: and training)?|training|work history|education and training|(?:professional |work |relevant )?experience|education|profile|summary|about me|languages?|interests?|contact(?:s| information)?|references?|awards?|publications?|achievements?|qualifications|personal details|volunteering|(?:technical |key )?skills|employment|білім[і]?|білім беру|білімі мен тәжірибесі|жеке қасиеттер|қосымша ақпарат|курстар|жұмыс тәжірибесі|тәжірибе|дағдылар|байланыс(?:тар)?|тілдер|жетістіктер|өзім туралы)$/iu;
const titleField = /^(?:название(?: проекта| сертификата)?|наименование|title|(?:project |certificate )?name|атауы|жоба атауы|сертификат атауы)$/iu;
const issuerField = /^(?:организация(?:[- ]эмитент|,? выдавшая сертификат)?|учебный центр|центр сертификации|выда(?:н|ла)|кем выдан|издатель|issuer|issuing organi[sz]ation|issued by|awarded by|provider|кем берілді|сертификат берген ұйым|ұйым|берген ұйым)$/iu;
const dateField = /^(?:дата(?: выдачи| получения)?|выдано|issued(?: on)?|issue date|date|күні|берілген күні)$/iu;
const skillsField = /^(?:навыки|технологии|стек|инструменты|skills|technologies|tech stack|stack|tools|дағдылар|технологиялар)$/iu;
const descriptionField = /^(?:описание|вклад|мой вклад|моя роль|результат|description|contribution|my role|responsibilities|role|роль|задачи|сипаттамасы|жоба сипаттамасы|сипаттама|үлесім)$/iu;
const statusField = /^(?:статус(?: проекта)?|status|мәртебесі)$/iu;
const linkField = /^(?:ссылка(?: на проект| на сертификат)?|репозиторий|link|url|credential url|repository|сілтеме)$/iu;
const startsField = /^(?:дата старта|дата начала(?: проекта)?|начало(?: проекта)?|start(?:ed)?(?: date| on)?|басталған күні)$/iu;
const endsField = /^(?:дата финиша|дата (?:окончания|завершения)(?: проекта)?|окончание(?: проекта)?|завершение(?: проекта)?|end(?:ed)?(?: date| on)?|finished(?: on)?|аяқталған күні)$/iu;
const periodField = /^(?:период(?: работы| проекта)?|сроки(?: проекта)?|даты(?: проекта)?|dates|period|duration|project dates|кезеңі)$/iu;
const expiresField = /^(?:действителен до|действует до|дата окончания(?: срока действия)?|срок действия|дата истечения(?: срока действия)?|expires?(?: on)?|valid until|expiration(?: date)?|expiry(?: date)?|жарамды)$/iu;
const credentialField = /^(?:credential (?:id|number)|certificate (?:id|number)|номер (?:сертификата|удостоверения)|идентификатор(?: сертификата)?|сертификат нөмірі)$/iu;
const metadata = [credentialField, issuerField, dateField, skillsField, descriptionField, statusField, linkField, expiresField, startsField, endsField, periodField];
const bullet = /^(?:[•●▪◦*‣►▸\uF0B7]\s*|(?:[–—-]|\(?\d{1,3}[.)])\s+)/u;
const linkCaption = /^(?:сайт|демо|репозиторий|ссылка|подробнее|посмотреть(?: проект| сертификат)?|verify(?: credential)?|show credential|показать (?:сертификат|удостоверение)|link|website|view (?:project|credential)|repository|demo)$/iu;
const detailsSeparator = /\s+[–—|]\s+|\s+[-]\s+/u;
const descriptiveLead = /^(?:разработал[аи]?|создал[аи]?|реализовал[аи]?|собрал[аи]?|участвовал[аи]?|построил[аи]?|исследовал[аи]?|отвечал[аи]?|worked|developed|built|implemented|designed|created|responsible|used|helped|жасадым|әзірледім)(?:\s|$)/iu;

function labeled(text) {
  const match = /^([^:：]{1,80})[:：]\s*(.*)$/u.exec(text);
  if (match) return {label:match[1].trim(), value:match[2].trim()};
  // LinkedIn omits the colon in “Issued May 2024”, “Credential ID …”.
  const linked = /^(issued by|awarded by|issued|expires?|valid until|выдано?|действителен до|credential id|сертификат нөмірі)\s+(.+)$/iu.exec(text);
  if (linked) return {label:linked[1], value:linked[2].trim()};
  const pair = /^(.{1,65}?)\s+[—–|]\s+(.+)$/u.exec(text);
  if (pair && (metadata.some(pattern => pattern.test(pair[1])) || titleField.test(pair[1]) || /^(?:проект|сертификат|project|certificate|жоба|куәлік)$/iu.test(pair[1]))) {
    return {label:pair[1], value:pair[2].trim()};
  }
  return {label:"", value:text};
}

function normalizedHeading(text) {
  return text.normalize("NFKC").toLowerCase().trim().replace(/^#{1,5}\s*/u, "")
    .replace(/\s*[（(]\d{1,2}[)）]\s*$/u, "").replace(/[:：]+$/u, "")
    .replace(/\s*&\s*/gu, " and ").replace(/\s+/gu, " ").trim();
}
function sectionOf(text) {
  if (text.length > 120) return;
  const name = normalizedHeading(text);
  const match = n => sectionNames.get(n) || sectionPatterns.find(([, pattern]) => pattern.test(n))?.[0];
  const exact = match(name);
  if (exact) return exact;
  // A bilingual heading only qualifies if both halves mean the same section.
  const parts = name.split(/\s*[/|]\s*/u);
  if (parts.length === 2 && match(parts[0]) === match(parts[1])) return match(parts[0]);
}


const months = [
  /^(?:jan(?:uary)?|янв(?:ар[ья])?|қаңтар(?:да|ы)?)$/iu, /^(?:feb(?:ruary)?|фев(?:р(?:ал[ья])?)?|ақпан(?:да|ы)?)$/iu,
  /^(?:mar(?:ch)?|мар(?:та?)?|наурыз(?:да|ы)?)$/iu, /^(?:apr(?:il)?|апр(?:ел[ья])?|сәуір(?:де|і)?)$/iu,
  /^(?:may|ма[йя]|мамыр(?:да|ы)?)$/iu, /^(?:jun(?:e)?|июн[ья]?|маусым(?:да|ы)?)$/iu,
  /^(?:jul(?:y)?|июл[ья]?|шілде(?:де|сі)?)$/iu, /^(?:aug(?:ust)?|авг(?:уста?)?|тамыз(?:да|ы)?)$/iu,
  /^(?:sep(?:t(?:ember)?)?|сен(?:т(?:ябр[ья])?)?|қыркүйек(?:те|і)?)$/iu, /^(?:oct(?:ober)?|окт(?:ябр[ья])?|қазан(?:да|ы)?)$/iu,
  /^(?:nov(?:ember)?|ноя(?:б(?:р[ья])?)?|қараша(?:да|сы)?)$/iu, /^(?:dec(?:ember)?|дек(?:абр[ья])?|желтоқсан(?:да|ы)?)$/iu,
];

function dateValue(text) {
  if (text.length > 64) return "";
  text = text.replace(/\s+(?:г(?:од[ау]?)?\.?|ж\.?)$/iu, "").trim();
  let year, month, day;
  const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/u.exec(text);
  const numeric = /^(?:(\d{1,2})[./])?(\d{1,2})[./](\d{4})$/u.exec(text);
  if (iso) [, year, month, day] = iso;
  else if (numeric) [, day, month, year] = numeric;
  else {
    const written = /^(?:(\d{1,2})\s+)?(\p{L}+)\.?\s+(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?(\d{4})$/iu.exec(text);
    if (!written || (written[1] && written[3])) return "";
    month = months.findIndex(pattern => pattern.test(written[2])) + 1;
    day = written[1] || written[3];
    year = written[4];
  }
  month = Number(month);
  if (month < 1 || month > 12 || Number(year) < 1) return "";
  const monthValue = year + "-" + String(month).padStart(2, "0");
  if (!day) return monthValue;
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(year), month - 1, Number(day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== Number(day)) return "";
  return monthValue + "-" + String(day).padStart(2, "0");
}

const present = /^(?:настоящее время|по настоящее время|н\.?\s*в\.?|сейчас|present|current|ongoing|now|қазіргі уақыт(?:қа дейін)?)$/iu;

// Parse only an entire date phrase, never a date in the narrative of a project.
function periodValue(text) {
  if (text.length > 150 || !/\d{4}/u.test(text)) return null;
  text = text.trim().replace(/^(?:с|from)\s+/iu, "");
  const single = dateValue(text);
  if (single) return {start: single, end: ""};
  for (const delimiter of text.matchAll(/[-–—−]|\s+(?:по|до|to|through|until)\s+/giu)) {
    const first = text.slice(0, delimiter.index).trim();
    const rest = text.slice(delimiter.index + delimiter[0].length).trim();
    if (!first || !rest) continue;
    const end = dateValue(rest);
    if (!end && !present.test(rest)) continue;
    let start = dateValue(first);
    // A single year can serve both months, as in “май — июнь 2025”.
    if (!start && end) {
      const month = months.findIndex(pattern => pattern.test(first.replace(/\.$/u, ""))) + 1;
      if (month) {
        const year = Number(end.slice(0, 4)) - Number(month > Number(end.slice(5, 7)));
        start = dateValue(year + "-" + String(month).padStart(2, "0"));
      }
    }
    if (start) return {start, end};
  }
  return null;
}

function projectStatus(text) {
  if (/^(?:в работе|в процессе|текущий|in progress|ongoing|active|орындалуда|жұмыс барысында)[.!]?$/iu.test(text)) return "active";
  if (/^(?:заверш[её]н[а]?|окончен|выполнен|completed|finished|done|аяқталды|аяқталған)[.!]?$/iu.test(text)) return "done";
  return "";
}

function safeUrl(raw) {
  try {
    const url = new URL(raw);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && url.href.length <= 1000) return url.href;
  } catch { /* A résumé can contain incomplete URLs. */ }
  return "";
}

function dateOnly(text) {
  if (/^[\d./, –—-]+(?:\s*г\.?)?$/u.test(text) && /\d{4}/u.test(text)) return true;
  return Boolean(periodValue(text));
}
function isTitleLike(text) {
  return text.length <= 160 && !descriptiveLead.test(text) && !/[.!?]$/u.test(text) && text.split(/\s+/).length <= 15;
}

function entryHeading(row) {
  return Boolean(row.heading || (!row.box && row.strong));
}

// Some portfolios group work by discipline instead of labelling it “Projects”.
// Only admit a named case when its own subtitle explicitly calls it a project.
function projectSubtitle(text) {
  const lead = text.split(/\s*\|\s*/u, 1)[0].trim();
  if (lead.length > 140 || /[.!?]$/u.test(lead)) return false;
  return /^(?:проект\s+(?:по |для |разработки |создания |стратегии |развития )\S|(?:[а-яё-]+(?:ый|ий|ой)\s+){1,4}проект$|(?:independent|research|personal|academic|student|design|content|marketing)(?: [a-z-]+){0,2} project$|project (?:to|for) \S)/iu.test(lead);
}

const projectName = /^(?:название проекта|наименование проекта|project (?:title|name)|жоба(?:ның)? атауы)$/iu;
const certificateName = /^(?:название сертификата|наименование сертификата|(?:certificate|credential) (?:title|name)|сертификат(?:тың)? атауы)$/iu;

function namedKind(label) {
  if (projectName.test(label)) return "project";
  if (certificateName.test(label)) return "certificate";
}

function sectionBoundary(text) {
  if (text.length > 150) return false;
  const heading = normalizedHeading(text);
  return otherSection.test(heading) || /^(?:knowledge|personal information|work experience|education|опыт работы|образование|білімі)\s*[/|]\s*/iu.test(heading);
}

// Word table cells and some PDF forms put a label on its own text line.
// Build a logical field while retaining both original rows for highlighting.
function fieldRows(rows) {
  const fields = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], next = rows[i + 1];
    const key = row.text.trim().replace(/[:：]$/u, "");
    const field = key.length <= 80 && (namedKind(key) || titleField.test(key) || metadata.some(pattern => pattern.test(key)));
    if (next && field && !sectionBoundary(key)) {
      const text = next.text.trim();
      const nextKey = text.replace(/[:：]$/u, "");
      const parsed = labeled(text);
      if (text && !sectionOf(nextKey) && !sectionBoundary(nextKey) && !namedKind(nextKey) &&
          !titleField.test(nextKey) && !metadata.some(pattern => pattern.test(nextKey) || pattern.test(parsed.label))) {
        fields.push({...row, text:key + ": " + text, originalRows:[row, next],
          urls:[...(row.urls || []), ...(next.urls || [])], skills:[...(row.skills || []), ...(next.skills || [])]});
        i++;
        continue;
      }
    }
    fields.push(row);
  }
  return fields;
}

function certificateDetails(text) {
  return text.split(/\s+[·•|]\s+|\s+[-–—]\s+(?=(?:expire|valid until|действителен|срок действия))/iu);
}

function titledCertificate(rows, i) {
  // A plain school/course or employer line provides no credential evidence.
  // A credential number, or an issuer followed by a credential date, does.
  let issuer = false, date = false;
  for (const next of rows.slice(i + 1, i + 4)) {
    for (const chunk of certificateDetails(next.text.trim())) {
      const {label, value} = labeled(chunk);
      if (sectionBoundary(label || value) || sectionOf(label || value) || entryHeading(next)) return false;
      if (credentialField.test(label) && value) return true;
      issuer ||= issuerField.test(label) && Boolean(value);
      date ||= (dateField.test(label) || expiresField.test(label)) && Boolean(dateValue(value));
      if (issuer && date) return true;
    }
  }
  return false;
}

// The preview keeps physical PDF lines; the editable field joins wraps within
// each paragraph. Keep bullets, dates and explicitly labelled fields distinct.
function projectDetails(rows) {
  const details = [];
  let previous;
  for (const {row, value} of rows) {
    const isBullet = bullet.test(row.text.trim());
    const {label} = labeled(value);
    if (row.urls?.length && /^(?:продукт|канал)$/iu.test(label)) {
      previous = null;
      continue;
    }
    const separate = metadata.some(pattern => pattern.test(label)) || dateOnly(value) || projectStatus(value) ||
      /^https?:\/\//iu.test(value) || linkCaption.test(value);
    const wrapped = !separate && !label && !isBullet && previous && row.box && previous.box && previous.page === row.page &&
      Math.abs(row.box.height - previous.box.height) < previous.box.height * .33 &&
      row.box.y - (previous.box.y + previous.box.height) < previous.box.height * .45 &&
      !row.gapBefore;
    if (wrapped) details[details.length - 1] += " " + value;
    else details.push((isBullet && !separate ? "• " : "") + value);
    previous = separate ? null : row;
  }
  return details;
}

function makeEntry(kind, rows, id) {
  const sourceText = rows.flatMap(({row}) => (row.originalRows || [row]).map(line => line.text)).join("\n");
  if (kind === "about") {
    return {id, kind, sourceText, fields:{bio: rows.map(line => line.value).join("\n")}};
  }
  let title = rows[0].value;
  const firstParts = title.split(detailsSeparator);
  title = firstParts.shift().trim();
  if (!title) return null;
  const fields = {title, description:"", status:"", issuer:"", issued_on:"", expires_on:"", started_on:"", ended_on:"", external_url:"", skills:[]};
  const descriptions = [], skills = new Set();
  for (const {row} of rows) {
    for (const skill of row.skills || []) skills.add(skill);
    if (!fields.external_url) {
      const urls = row.urls || [];
      const printed = row.text.match(/https?:\/\/[^\s<>"{}]+/giu) || [];
      for (const raw of [...urls, ...printed.map(url => url.replace(/[.,;:!?\])»]+$/u, ""))]) {
        const url = safeUrl(raw);
        if (url) { fields.external_url = url; break; }
      }
    }
  }

  const body = rows.slice(1);
  // Dates may appear in the title, a role subtitle after a pipe, or a standalone
  // metadata row. Read physical lines before soft-wrapped descriptions are joined.
  if (kind === "project") {
    const titleSuffix = rows[0].value.match(detailsSeparator);
    const timeline = titleSuffix ? [rows[0].value.slice(titleSuffix.index + titleSuffix[0].length)] : [];
    for (const text of [...timeline, ...body.map(line => line.value)]) {
      const {label, value} = labeled(text);
      if (startsField.test(label)) fields.started_on ||= dateValue(value);
      else if (endsField.test(label)) fields.ended_on ||= dateValue(value);
      else if (!label || periodField.test(label) || dateField.test(label)) {
        const period = periodValue(value.split("|").at(-1));
        if (period) {
          fields.started_on ||= period.start;
          fields.ended_on ||= period.end;
        }
      }
    }
  }
  const details = [...firstParts, ...(kind === "project" ? projectDetails(body) : body.flatMap(line => certificateDetails(line.value)))];
  for (let i = 0; i < details.length; i++) {
    const detail = details[i];
    const {label, value} = labeled(detail);
    if (kind === "certificate") {
      if (credentialField.test(label)) continue;
      if (issuerField.test(label)) {
        if (dateOnly(value)) fields.issued_on ||= dateValue(value);
        else fields.issuer ||= value;
        continue;
      }
      if (expiresField.test(label)) { fields.expires_on ||= dateValue(value); continue; }
      if (dateField.test(label) || dateOnly(detail) || periodField.test(label)) {
        const period = periodValue(value);
        fields.issued_on ||= period?.start || "";
        fields.expires_on ||= period?.end || "";
        continue;
      }
      // In the common “Title — Issuer, date” layout the words after the
      // separator identify the issuer. A lone year keeps its original precision in the source.
      if (i === 0 && firstParts.length && !label && !/^https?:/i.test(detail)) {
        const issuerDate = /[,;(]\s*(?=\d|[\p{L}]+\.?\s+\d)/u.exec(detail);
        if (issuerDate) {
          fields.issuer ||= detail.slice(0, issuerDate.index).trim();
          const suffix = detail.slice(issuerDate.index + issuerDate[0].length).replace(/\)$/u, "");
          fields.issued_on ||= dateValue(suffix);
        } else fields.issuer ||= detail;
      } else if (i === 0 && !label && !fields.issuer && isTitleLike(detail)) {
        fields.issuer = detail;
      }
    } else {
      const status = projectStatus(value);
      if (status) fields.status = status;
      else if (!metadata.some(pattern => pattern.test(label)) || descriptionField.test(label)) {
        if (!/^https?:\/\//iu.test(detail) && !linkCaption.test(detail) && !dateOnly(detail)) descriptions.push(descriptionField.test(label) ? value : detail);
      }
    }
  }
  fields.description = descriptions.join("\n");
  fields.skills = [...skills];
  return {id,kind,sourceText,fields};
}

// Build exactly one draft from the range selected by its owner. Reuse the same
// field extraction as automatic detection; preserve the entire source for review.
export function manualEntry(kind, chosenLines, id = "manual-entry") {
  if (!["project", "certificate", "about"].includes(kind) || !Array.isArray(chosenLines)) return null;
  const source = chosenLines.map(line => typeof line === "string" ? {text:line} : line)
    .filter(line => typeof line?.text === "string" && line.text.trim());
  const rows = [];
  for (const row of fieldRows(source)) {
    let value = row.text.trim().replace(bullet, "");
    if (!rows.length) {
      const parsed = labeled(value);
      if (sectionOf(parsed.label || value) === kind || namedKind(parsed.label) === kind || titleField.test(parsed.label)) {
        if (!parsed.label || !parsed.value) continue;
        value = parsed.value;
      }
    }
    rows.push({row, value});
  }
  if (!rows.length) return null;
  const entry = makeEntry(kind, rows, id);
  if (entry) entry.sourceText = source.map(row => row.text).join("\n");
  return entry;
}

// Mutates only entryId on the supplied document lines. For PDFs a stream is
// one logical column; a record can continue on the next physical page.
export function extractEntries(streams) {
  const entries = [];
  for (const stream of streams) {
    const rows = fieldRows(stream);
    let kind = "", group = [], hasDetail = false, standalone = false;
    function flush() {
      if (group.length) {
        const entry = makeEntry(kind, group, "entry-" + (entries.length + 1));
        if (entry) {
          entries.push(entry);
          for (const {row} of group) {
            for (const line of row.originalRows || [row]) line.entryId = entry.id;
          }
        }
      }
      group = []; hasDetail = false;
    }
    for (const [i, row] of rows.entries()) {
      const raw = row.text.trim();
      if (!raw) continue;
      const value = raw.replace(bullet, "").trim();
      const {label, value:tail} = labeled(value);
      const section = namedKind(label) || sectionOf(label || value);
      // Linked profile and portfolio captions in résumé headers do not start new sections.
      if (section && ((!label && row.urls?.length) || /^https?:\/\//iu.test(tail))) continue;
      if (section) {
        flush(); kind = section; standalone = false;
        if (label && tail) group.push({row, value:tail});
        continue;
      }
      const largerHeading = row.sectionHeading && group.length && row.fontSize > group[0].row.fontSize * 1.04;
      if (largerHeading || (sectionBoundary(label || value) &&
          !(kind !== "about" && group.length && label && tail && skillsField.test(label)))) {
        flush(); kind = ""; standalone = false; continue;
      }
      if (standalone && entryHeading(row)) { flush(); kind = ""; standalone = false; }
      if (!kind) {
        if (!entryHeading(row) || row.sectionHeading || !isTitleLike(value)) continue;
        const next = rows[i + 1];
        if (next && projectSubtitle(next.text)) kind = "project";
        else if (titledCertificate(rows, i)) kind = "certificate";
        else continue;
        standalone = true;
      }
      if (kind === "about") {
        group.push({row, value:raw});
        continue;
      }
      if (titleField.test(label)) {
        flush();
        if (tail) group.push({row,value:tail});
        continue;
      }
      const field = metadata.some(pattern => pattern.test(label));
      const detail = (row.urls?.length && (label || linkCaption.test(value))) || field || dateOnly(value) || projectStatus(value) || /^https?:\/\//iu.test(value) || descriptiveLead.test(value);
      if (!group.length && detail) continue;
      if (group.length && !detail && isTitleLike(value)) {
        const first = group[0].row;
        const visualTitles = kind === "project" && first.box && first.heading;
        const datedSubtitle = kind === "project" && /\|[^|]*\b(?:19|20)\d{2}\b/u.test(value);
        const titleSignal = entryHeading(row) || (!visualTitles && !datedSubtitle && (
          row.strong || row.breakBefore || row.gapBefore || detailsSeparator.test(value) ||
          (bullet.test(raw) && bullet.test(first.text.trim())) ||
          (hasDetail && !bullet.test(raw) && /^\p{Lu}/u.test(value))
        ));
        if (titleSignal) flush();
      }
      if (group.length) hasDetail ||= Boolean(detail) || !isTitleLike(value) || kind === "certificate";
      else hasDetail = detailsSeparator.test(value);
      group.push({row, value});
    }
    flush();
  }
  return entries;
}

// Offer source paragraphs/lines for manual bio selection when a résumé has no
// recognized introduction. Only the passage chosen by the student enters a draft.
export function bioPassages(streams, entries) {
  if (entries.some(entry => entry.kind === "about")) return [];
  const passages = [];
  for (const lines of streams) {
    for (const line of lines) {
      const text = line.text.trim();
      if (text) passages.push(text);
      if (passages.length === 2000) return passages;
    }
  }
  return passages;
}
