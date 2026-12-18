const labels = {
  kind: {job: "Работа", internship: "Стажировка"},
  employment: {full: "Полная", part: "Частичная"},
  work_format: {office: "Офис", remote: "Удалённо", hybrid: "Гибрид"},
  channel: {form: "Внешняя форма", email: "Электронная почта", telegram: "Telegram"},
};

const entities = {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"};
function escape(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => entities[char]);
}

// Plain text from the editor is always escaped, including list items.
function prose(text) {
  const blocks = [];
  let lines = [], list = false;
  function flush() {
    if (lines.length) blocks.push(list ? "<ul><li>" + lines.join("</li><li>") + "</li></ul>"
      : "<p>" + lines.join("<br>") + "</p>");
    lines = [];
  }
  for (const line of (text || "").split(/\r?\n/)) {
    if (!line.trim()) { flush(); continue; }
    const bullet = line.trim().match(/^[•*–-]\s+(.+)$/u);
    if (Boolean(bullet) !== list) flush();
    list = Boolean(bullet);
    lines.push(escape(bullet ? bullet[1] : line.trim()));
  }
  flush();
  return blocks.join("");
}

function webAddress(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

function applicationAddress(channel, value = "") {
  if (channel === "form") return webAddress(value);
  if (channel === "telegram") {
    const match = value.match(/^(?:@|https:\/\/t\.me\/)([a-z][a-z\d_]{3,31})\/?$/i);
    return match ? "https://t.me/" + match[1] : "";
  }
  if (channel === "email" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) {
    return "mailto:" + encodeURIComponent(value).replace(/%40/gi, "@");
  }
  return "";
}

const section = (title, content) => content ? '<section class="vacancy-section"><h2>' + title + "</h2>" + content + "</section>" : "";
const fact = (label, text) => text ? "<div><dt>" + label + "</dt><dd>" + escape(text) + "</dd></div>" : "";
const external = 'target="_blank" rel="noopener noreferrer"';
const formatDate = new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "long", year: "numeric", timeZone: "UTC"});

export function renderVacancy(job, {preview = false, editUrl} = {}) {
  const name = job.employer || "";
  const localPath = path => typeof path === "string" && /^\/(?![\/\\])/.test(path) && !/[\\\s]/.test(path);
  const mark = localPath(job.logo_url) ? '<img class="employer-mark" alt="" width="48" height="48" src="' + escape(job.logo_url) + '">'
    : '<span class="employer-mark employer-initial" aria-hidden="true">' + escape(Array.from(name)[0]?.toUpperCase()) + '</span>';
  const destination = applicationAddress(job.channel, job.destination);
  const channel = labels.channel[job.channel] || "";
  const apply = preview && channel ? '<button type="button" class="tn-btn" disabled>Откликнуться</button>'
    : job.live && destination ? '<a class="tn-btn" href="' + escape(destination) + '" ' + (job.channel === "email" ? "" : external) + '>Откликнуться</a>' : "";
  const edit = !preview && localPath(editUrl) ? '<a class="tn-link" href="' + escape(editUrl) + '">Редактировать</a>' : "";
  const status = !preview && !job.live && job.state_label ? '<span class="vacancy-type">' + escape(job.state_label) + '</span>' : "";
  const date = new Date(job.deadline + "T12:00:00Z");
  const facts = [
    fact("Тип предложения", labels.kind[job.kind]), fact("Занятость", labels.employment[job.employment]),
    fact("Формат", labels.work_format[job.work_format]), fact("Город", job.city), fact("Оплата", job.salary),
    fact("Отклик до", Number.isFinite(date.getTime()) ? formatDate.format(date) : ""),
  ].join("");
  const site = webAddress(job.employer_website);
  const skills = (job.skills || []).map(skill => typeof skill === "string" ? skill : skill.name).filter(Boolean);
  const tags = skills.length ? '<div class="skill-tags" role="group" aria-label="Навыки">' +
    skills.map(name => "<span>" + escape(name) + "</span>").join("") + "</div>" : "";
  const about = prose(job.company_about || job.employer_description) +
    (site ? '<a class="tn-link" href="' + escape(site) + '" ' + external + '>Сайт компании</a>' : "");
  const sections = section("О компании", about) + section("Чем предстоит заниматься", prose(job.tasks)) +
    section("Кого ищут", prose(job.requirements) + tags) + section("Условия", prose(job.conditions)) +
    section("Как откликнуться", prose(job.application_notes));
  return '<article class="vacancy-detail"><header class="vacancy-hero">' +
    (name || status ? '<div class="vacancy-identity">' + (name ? mark + "<span>" + escape(name) + "</span>" : "") + status + "</div>" : "") +
    "<h1>" + escape(job.title || "Новая вакансия") + "</h1>" +
    (job.intro ? '<div class="vacancy-intro">' + prose(job.intro) + "</div>" : "") +
    (apply || edit ? '<div class="vacancy-actions">' + apply + (apply ? "<span>" + channel + "</span>" : "") + edit + "</div>" : "") +
    '</header><div class="vacancy-layout">' +
    (facts ? '<aside class="vacancy-facts"><h2>Коротко о вакансии</h2><dl>' + facts + '</dl></aside>' : "") +
    (sections ? '<div class="vacancy-sections">' + sections + '</div>' : "") + '</div></article>';
}

export function bindVacancyPreview(form, context) {
  const trigger = form.querySelector("[data-vacancy-preview]");
  trigger.addEventListener("click", () => {
    const fields = {};
    for (const name of ["title", "intro", "company_about", "tasks", "requirements", "conditions", "application_notes",
      "kind", "employment", "work_format", "city", "salary", "channel", "destination", "deadline"]) {
      fields[name] = form.elements.namedItem(name)?.value.trim() || "";
    }
    const dialog = document.createElement("dialog");
    dialog.className = "vacancy-preview-dialog";
    dialog.setAttribute("aria-label", "Предпросмотр вакансии");
    dialog.innerHTML = '<header class="vacancy-preview-bar"><strong>Предпросмотр вакансии</strong>' +
      '<button type="button" aria-label="Закрыть предпросмотр" autofocus>×</button></header>' +
      renderVacancy({...fields, ...context()}, {preview: true});
    dialog.querySelector("button").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (trigger.isConnected && document.activeElement === document.body) trigger.focus({preventScroll: true});
    }, {once: true});
    form.append(dialog);
    dialog.showModal();
  });
}
