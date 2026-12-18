// Unrecognised words are only proposed when the author explicitly listed skills.
// Each hit keeps offsets in the original line so PDF and Word can highlight it.
const heading = /^(?:(?:(?:ключевые|технические|профессиональные|основные|гибкие|личные)\s+)?(?:навыки|компетенции)(?:\s+и\s+(?:инструменты|технологии|компетенции))?|стек(?: технологий)?|технологии(?: и инструменты)?|инструменты(?: и технологии)?|(?:key |technical |professional |core |soft |hard |digital |top )?(?:skills|competencies|proficiencies)(?:\s+(?:and|&)\s+(?:tools|technologies|expertise|competencies))?|tech(?:nology)? stack|technologies(?: and tools)?|tools(?: and technologies)?|(?:негізгі |техникалық |кәсіби |жеке )?(?:дағдылар(?:ым)?|құзыреттер)|технологиялар(?: мен құралдар)?|құралдар)$/iu;
const subsection = /^(?:языки программирования|фреймворки|базы данных|аналитика|дизайн|инструменты|технологии|programming languages|frameworks|databases|libraries|platforms|tools|design tools|visualization|аналитикалық құралдар|бағдарламалау тілдері)$/iu;
const stop = /^(?:опыт(?: работы)?|профессиональный опыт|образование(?: и достижения)?|о себе|обо мне|контакты|проекты|портфолио|достижения|сертификаты|курсы|языки(?: общения)?|дополнительная информация|(?:work |professional )?(?:experience|history)|education|about(?: me)?|summary|certifications?|certificates?|projects?|hobbies|courses|languages(?: spoken)?|contact(?: details|s)?|interests|qualifications|achievements|жобалар|тілдер|білімі?|жұмыс тәжірибесі|байланыс(?:тар)?|сертификаттар|өзім туралы)(?:$|\s*[:/|–—-])/iu;
const level = /^(?:(?:уровень\s+)?(?:начальный|базовый|средний|уверенный|продвинутый|экспертный)(?:\s+уровень)?|(?:beginner|basic|intermediate|advanced|expert|proficient|professional)(?:\s+level)?|бастапқы|орташа|жоғары|[A-C][12]|\d{1,2}\+?\s*(?:год(?:а)?|лет|years?|yrs?))$/iu;
const itemBullet = /^\s*(?:[•●▪◦*‣►▸\uF0B7]\s*|(?:[–—-]|\(?\d{1,2}[.)])\s+)/u;
const prose = /(?:^|\s)(?:I|we|my|our|am|is|are|was|worked|created|developed|helped|have|completed|built|managed|я|мы|моя|работал[аи]?|изучал[аи]?|создал[аи]?|владею|использую|разработал[аи]?|мен|біз|әзірледім|қолдандым)(?:\s|$)/iu;
const unfinished = /(?:^|\s)(?:и|или|в|на|с|для|из|к|от|по|без|при|за|как|and|or|the|for|with|of|to|мен|және|үшін)$/iu;
const noValue = /^(?:нет|не указано|отсутствуют|none|n\/?a|жоқ)$/iu;

function scanItems(text, offset, hits) {
  const proposed = [];
  if (text.length > 1000) return proposed;
  // A category name in bold may be extracted immediately before the comma-separated list.
  const caption = /^[\p{L}][\p{L} -]{1,60}\.\s+(?=.{1,90}[,;])/u.exec(text);
  if (caption && !prose.test(caption[0])) {
    text = text.slice(caption[0].length);
    offset += caption[0].length;
  }
  // Two named products may be joined with “и” or “and”. Leave multiword
  // competencies such as “управление рисками и аудит” intact.
  const tokens = text.replace(/([A-Z][A-Za-z\d.+#/-]*(?: [A-Z][A-Za-z\d.+#/-]*)*) (?:и|and|және) (?=[A-Z][A-Za-z\d.+#/-]*(?: |[,;|.]|$))/gu,
    (all, left) => left + ";".padEnd(all.length - left.length, " "));
  const delimited = /[,;|•▪\t]/u.test(tokens);
  for (const part of tokens.matchAll(/[^,;|•▪\t]+/gu)) {
    let name = part[0].trim().replace(itemBullet, "");
    if (delimited && name.endsWith(".")) name = name.slice(0, -1).trimEnd();
    const qualifier = name.match(/\s*(?:\(([^()]+)\)|\s[-–—:]\s*(.+))$/u);
    if (qualifier && level.test((qualifier[1] || qualifier[2]).trim())) {
      name = name.slice(0, qualifier.index).trim();
    }
    if (!name || name.length > 55 || name.split(/\s+/u).length > 5) continue;
    if (!/\p{L}/u.test(name) || !/^[\p{L}\p{M}\d .+#&/'’()_@-]+$/u.test(name)) continue;
    if (/[@!?=:]|\.\s|[.!?]$|https?|www\.|(?:\p{L}|\d)\.(?:com|io|net|org|ru|kz|dev)(?:\/|$)|\d{4}|\d{1,2}[./-]\d{1,2}[./-]\d{2}/u.test(name)) continue;
    if (name.includes(" / ") || /\s[-–—]\s/u.test(name) || prose.test(name) || level.test(name) || noValue.test(name) || unfinished.test(name)) continue;
    if (stop.test(name) || heading.test(name) || subsection.test(name)) continue;
    const start = offset + part.index + part[0].indexOf(name), end = start + name.length;
    if (hits.some(hit => hit.start < end && start < hit.end)) continue;
    const value = name.replace(/\s+/gu, " ");
    proposed.push({kind:"skill", field:null, label:value, value, start, end, listed:true});
  }
  return proposed;
}

function continuesList(prev, line, rightEdge) {
  if (!line?.box || !prev.box || prev.page !== line.page || line.sectionHeading || line.heading ||
      line.urls?.length || itemBullet.test(line.text) || stop.test(line.text.trim()) || line.text.includes(":")) return false;
  if (!/[,;|]/u.test(prev.text) || /[.!?]\s*$/u.test(prev.text)) return false;
  const gap = line.box.y - (prev.box.y + prev.box.height);
  return gap >= -prev.box.height * .15 && gap < prev.box.height * .65 &&
    Math.abs(prev.box.x - line.box.x) < .04 && prev.box.x + prev.box.width > rightEdge - .09;
}

export function listedSkillsInStream(lines, accept) {
  let inSkills = false, interrupted = false, bulletsOnly = false;
  const edges = lines.filter(line => line.box).map(({box}) => box.x + box.width).sort((a,b) => a-b);
  const rightEdge = edges[Math.floor(edges.length * .85)];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], bullet = itemBullet.exec(line.text);
    let offset = bullet?.[0].length ?? line.text.length - line.text.trimStart().length;
    const content = line.text.slice(offset).trimEnd();
    const colon = content.search(/[:：]/u);
    const key = (colon < 0 ? content : content.slice(0, colon)).trim();
    if (heading.test(key) || (inSkills && subsection.test(key))) {
      bulletsOnly = (!inSkills || bulletsOnly) && colon >= 0 && Boolean(content.slice(colon + 1).trim());
      inSkills = true;
      interrupted = false;
      if (colon < 0 || !content.slice(colon + 1).trim()) continue;
      offset += colon + 1;
    } else {
      if (!inSkills || !content || level.test(content)) continue;
      if ((bulletsOnly && !bullet) || line.sectionHeading || line.heading || line.urls?.length || colon >= 0 || stop.test(content)) {
        inSkills = false;
        continue;
      }
      if (interrupted && !bullet && !/[,;|•▪\t]/u.test(content)) continue;
    }

    // PDF wraps an enumerated skill across physical lines. Restore the phrase
    // for parsing, then map each hit back to its own words on each source line.
    const parts = [{line, start:0}];
    let text = line.text;
    const known = [...(line.knownHits || [])];
    while (text.length < 700 && continuesList(lines[i], lines[i + 1], rightEdge)) {
      const next = lines[++i], start = text.length + 1;
      parts.push({line:next, start});
      text += " " + next.text;
      for (const hit of next.knownHits || []) known.push({start:hit.start + start, end:hit.end + start});
    }
    const hits = scanItems(text.slice(offset), offset, known);
    interrupted = !hits.length && !known.length;
    for (const hit of hits) {
      for (const part of parts) {
        const start = Math.max(hit.start - part.start, 0), end = Math.min(hit.end - part.start, part.line.text.length);
        if (start < end) accept(part.line, {...hit, start, end});
      }
    }
  }
}
