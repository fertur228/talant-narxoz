import {validContactEmail, validContactPhone} from "./contact-values.mjs";

// Local display names supplement the shared dictionary for common tools not yet
// in the catalogue. On import the server resolves the chosen name again.
const commonNames = [
  ["Python", "Python (computer programming)"], ["Java", "Java (computer programming)"],
  ["JavaScript", "JS"], ["TypeScript", "TS"], ["C++"], ["C#"], [".NET"], ["Golang", "Go (computer programming)", "Go"],
  ["HTML", "HTML5"], ["CSS", "CSS3"], ["React", "React.js", "ReactJS"], ["Vue.js", "VueJS"],
  ["Angular"], ["Next.js"], ["Node.js", "NodeJS"], ["Django"], ["FastAPI"], ["Flask"],
  ["PostgreSQL", "Postgres"], ["MySQL"], ["SQL"], ["SQLite"], ["MongoDB"], ["Redis"],
  ["Git"], ["Docker"], ["Kubernetes", "K8s"], ["Linux"], ["Bash"], ["CI/CD"],
  ["Figma"], ["Adobe Photoshop", "Photoshop"], ["Adobe Illustrator"], ["Adobe InDesign"],
  ["Microsoft Excel", "Excel", "MS Excel"], ["Microsoft PowerPoint", "PowerPoint"],
  ["Power BI", "Microsoft Power BI"], ["Tableau"], ["Google Analytics"], ["Jira"], ["Scrum"],
  ["машинное обучение", "machine learning"], ["анализ данных", "data analysis"],
  ["управление проектами", "project management"], ["публичные выступления", "public speaking"],
  ["продуктовая аналитика", "product analytics", "өнім аналитикасы"],
  ["управление продуктом", "product management", "өнімді басқару"],
  ["A/B-тестирование", "A/B testing", "A/B тестирование", "A/B-тесты", "A/B-тестілеу"],
  ["исследование пользователей", "user research", "UX research", "UX-исследования"],
  ["прототипирование", "prototyping", "прототиптеу"],
  ["финансовое моделирование", "financial modeling", "financial modelling"],
  ["бизнес-анализ", "business analysis", "бизнес-талдау"],
  ["контент-маркетинг", "content marketing", "контент маркетинг"],
  ["поисковая оптимизация", "search engine optimization", "SEO"],
  ["маркетинг в социальных сетях", "social media marketing", "SMM"],
  ["Google Sheets", "Google Таблицы"], ["Google Ads"], ["Яндекс Метрика", "Яндекс.Метрика"],
  ["Notion"], ["Trello"], ["Miro"], ["Canva"], ["Looker Studio"],
  ["Power Query"], ["pandas"], ["NumPy"], ["scikit-learn"], ["PyTorch"],
  ["GitHub Actions"], ["GitLab CI", "GitLab CI/CD"], ["REST API", "RESTful API"],
  ["React Native"], ["Flutter"], ["SwiftUI"], ["Unity"], ["AutoCAD"], ["Blender"],
];

const tokenize = text => [...text.matchAll(/[\p{L}\p{M}\p{N}_]+|[^\s]/gu)];
const fold = token => token.normalize("NFKC").toLowerCase().replace(/[\u2010\u2011]/g, "-");
const shortCase = /^[a-z]{1,2}$/i;
const urlPattern = /(?:https?:\/\/|www\.|(?:github\.com|(?:[a-z]{2}\.)?linkedin\.com|t\.me|telegram\.me)\/)[^\s<>{}"'|]+/giu;
const socialLabel = /(?<![\p{L}\p{N}_@/.])(?<service>git\s?hub|гитхаб|linked\s?in|telegram|телеграмм?|tg|тг)(?<separator>[ \t]*[:=–—-][ \t]*|[ \t]+)(?<handle>@?[a-z\d][a-z\d._~-]*|\/?in\/[a-z\d._~-]+)(?=$|[\s,;|)»])/giu;
const githubReserved = new Set("about account apps blog collections contact dashboard discussions enterprise events explore features issues join login logout marketplace new notifications orgs organizations pricing pulls readme search security settings signup site sponsors stars topics trending users".split(" "));
const telegramReserved = new Set(["s","c","m","joinchat","share","proxy","socks","addstickers","addemoji","addlist","invoice","login","iv","boost","contact","web"]);

// Build the token index once per selected PDF. Longer names win and punctuation
// is significant (C#, C++, .NET and CI/CD are not ordinary word-boundary cases).
export function makeSkillIndex(rows) {
  const root = new Map();
  const owners = new Map();
  function add(label, name, exact) {
    if (typeof label !== "string" || !label.trim()) return;
    const words = tokenize(label).map(word => fold(word[0]));
    if (!words.length) return;
    let children = root, node;
    for (const word of words) {
      if (!children.has(word)) children.set(word, {children: new Map()});
      node = children.get(word);
      children = node.children;
    }
    // An exact dictionary name takes priority over an ambiguous alias.
    if (node.exact && !exact) return;
    if (node.name && node.name !== name && !exact) {
      node.ambiguous = true;
      return;
    }
    Object.assign(node, {name, exact, spelling: label, ambiguous: false});
  }
  for (const [name, ...aliases] of rows) {
    if (typeof name !== "string" || !name.trim()) continue;
    for (const label of [name,...aliases]) {
      if (typeof label !== "string" || !label.trim()) continue;
      const key = fold(label);
      if (!owners.has(key) || label === name) owners.set(key, name);
      add(label, name, label === name);
    }
  }
  for (const labels of commonNames) {
    const name = labels.map(label => owners.get(fold(label))).find(Boolean) || labels[0];
    for (const label of labels) if (!owners.has(fold(label))) add(label, name, false);
  }
  return root;
}

// Keep source offsets for overlays. Normalize typographic punctuation only in the proposed value.
const emailPattern = /(?<![\p{L}\p{N}_.@+-])[a-z0-9_][a-z0-9.!#$%&'*+/=?^_`{}~-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/giu;
const phonePattern = /(?<![\p{L}\p{N}_@+#/.-])(?:\+[ \u00a0\u202f]*)?\(?[0-9](?:[0-9 ()\t\u00a0\u202f.\u2010\u2011\u2012–—-]*[0-9])?/gu;
const phoneLabel = /(?:тел(?:ефон)?(?:ный номер)?|моб(?:ильный)?|байланыс нөмірі|нөмір|ұялы|телефон нөмірі|tel(?:ephone)?|phone(?: number)?|mobile|cell|whatsapp)[. \t:=–—-]*$/iu;
const idLabel = /(?:\b(?:id|iin|bin|isbn|certificate|credential|number)|иин|бин|удостоверени[ея]|сертификат[а]?|идентификатор|артикул|номер заказа|№)[. #\t:=–—-]*$/iu;
const dateNumber = /^(?:(?:19|20)\d{2}[ .-]+(?:19|20)\d{2}|\d{4}[ .-]+\d{1,2}[ .-]+\d{1,2}|\d{1,2}[ .-]+\d{1,2}[ .-]+\d{2,4})$/;
const normalizePhone = raw => raw.replace(/[\t\u00a0\u202f]/g, " ").replace(/[\u2010\u2011\u2012–—.]/g, "-");
const contactHit = (field, value) => ({kind:"contact", field, value, label:value});

function phoneInText(raw, prefix, suffix) {
  const value = normalizePhone(raw);
  if (!validContactPhone(value) || dateNumber.test(value) || /^[\p{L}\p{N}_@/]/u.test(suffix)) return null;
  const labeled = phoneLabel.test(prefix);
  if (!labeled && idLabel.test(prefix)) return null;
  const digits = value.replace(/[^0-9]/g, "");
  // Short local numbers need a phone label. An unlabelled long numeric ID is not evidence of a phone.
  const alone = /^[\s|•·]*$/.test(prefix) && /^[\s,;|•·.]*$/.test(suffix);
  const groups = value.match(/\d+/g);
  const grouped = groups.length >= 3 && groups.every(group => group.length <= 4);
  if (!labeled && !value.startsWith("+") &&
      !(digits.length >= 10 && digits.length <= 11 && (grouped || (alone && groups.length === 1) || /^[78]7\d{9}$/.test(digits)))) return null;
  if (!labeled && /(?:^| )\d{4} *- *\d{4}(?: |$)/.test(value)) return null;
  return contactHit("phone", value);
}

export function profileContact(link) {
  if (typeof link !== "string") return null;
  if (/^(?:mailto|tel):/i.test(link)) {
    const email = /^mailto:/i.test(link);
    const address = email ? link.slice(7).split("?")[0] : link.slice(4);
    let value;
    try { value = decodeURIComponent(address); } catch { return null; }
    if (email) return validContactEmail(value) ? contactHit("contact_email", value) : null;
    value = normalizePhone(value);
    return validContactPhone(value) ? contactHit("phone", value) : null;
  }
  let url;
  try { url = new URL(/^https?:\/\//i.test(link) ? link : "https://" + link); }
  catch { return null; }
  if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/$/, "");
  let field, value;
  if (host === "github.com" && /^\/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(path) &&
      !githubReserved.has(path.slice(1).toLowerCase())) {
    field = "github"; value = "https://github.com" + path;
  } else if ((host === "t.me" || host === "telegram.me") && /^\/[a-z][a-z\d_]{0,31}$/i.test(path) &&
      !telegramReserved.has(path.slice(1).toLowerCase())) {
    field = "telegram"; value = "https://t.me" + path;
  } else if (/^(?:[a-z]{2}\.)?linkedin\.com$/.test(host) && /^\/in\/[\p{L}\p{M}\p{N}_.~-]+$/iu.test(decodePath(path))) {
    field = "linkedin"; value = "https://www.linkedin.com" + path + "/";
  } else return null;
  if (value.length > 500) return null;
  return {kind: "contact", field, value, label: value};
}
function decodePath(path) {
  try { return decodeURIComponent(path); } catch { return ""; }
}

export function findMatches(text, index) {
  const hits = [], urls = [];
  for (const match of text.matchAll(urlPattern)) {
    const start = match.index;
    const raw = match[0].replace(/[.,;:!?\])»]+$/gu, "");
    const end = start + raw.length;
    urls.push([start, end]);
    // Do not reinterpret a substring of a different site's address or an email.
    if (start && /[\p{L}\p{N}_.@/-]/u.test(text[start - 1])) continue;
    const contact = profileContact(raw);
    if (contact) hits.push({start, end, ...contact});
  }
  const overlaps = (start, end) => urls.some(([left, right]) => start < right && left < end);
  for (const match of text.matchAll(emailPattern)) {
    const value = match[0], start = match.index, end = start + value.length;
    if (overlaps(start, end) || /^(?:[\p{L}\p{N}_@/-]|\.[.\p{L}\p{N}_-])/u.test(text.slice(end)) || !validContactEmail(value)) continue;
    hits.push({start, end, ...contactHit("contact_email", value)});
    urls.push([start, end]);
  }
  for (const match of text.matchAll(phonePattern)) {
    const start = match.index, end = start + match[0].length;
    if (overlaps(start, end)) continue;
    const contact = phoneInText(match[0], text.slice(0, start), text.slice(end));
    if (contact) {
      hits.push({start, end, ...contact});
      urls.push([start, end]);
    }
  }
  for (const match of text.matchAll(socialLabel)) {
    const {service, separator} = match.groups;
    const start = match.index + match[0].length - match.groups.handle.length;
    const handle = match.groups.handle.replace(/[.]$/, "");
    if (urls.some(([left, right]) => start >= left && start < right)) continue;
    const explicit = handle.startsWith("@") || /^\/?in\//i.test(handle);
    const nextText = text.slice(start + match.groups.handle.length);
    // Bare usernames need an actual field delimiter and a complete field.
    // Prose such as “GitHub Actions” or “Telegram: worked on bots” is not a contact.
    if (!explicit && (separator.trim() === "" || !/^\s*(?:$|[|,;)»])/u.test(nextText))) continue;
    const username = handle.replace(/^@/, "");
    let base;
    if (/^(git|гит)/i.test(service)) base = "github.com/";
    else if (/^linked/i.test(service)) {
      if (!explicit && !/[-\d]/.test(username)) continue;
      base = "linkedin.com/in/";
    } else base = "t.me/";
    const contact = profileContact(base + (/^linked/i.test(service) ? username.replace(/^\/?in\//i, "") : username));
    if (contact) {
      const end = start + handle.length;
      hits.push({start, end, ...contact});
      urls.push([match.index, end]);
    }
  }
  urls.sort((a,b) => a[0] - b[0]);
  const words = tokenize(text);
  let urlIndex = 0;
  for (let i = 0; i < words.length; i++) {
    const start = words[i].index;
    while (urlIndex < urls.length && urls[urlIndex][1] <= start) urlIndex++;
    if (urlIndex < urls.length && start >= urls[urlIndex][0]) continue;
    let children = index, best;
    for (let j = i; j < words.length; j++) {
      if (urlIndex < urls.length && words[j].index >= urls[urlIndex][0]) break;
      const node = children.get(fold(words[j][0]));
      if (!node) break;
      const end = words[j].index + words[j][0].length;
      if (node.name && !node.ambiguous && (!shortCase.test(node.spelling) ||
          text.slice(start,end) === node.spelling)) {
        best = {j, start, end, kind:"skill", value:node.name, label:node.name, field:null};
      }
      children = node.children;
    }
    if (best) {
      const {j, ...hit} = best;
      hits.push(hit);
      i = j;
    }
  }
  return hits.sort((a,b) => a.start - b.start);
}
