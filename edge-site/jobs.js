import "../static/catalog-filters.js";
import {
  sb,
  html,
  navigate,
  showPage,
  notify,
  skillPicker,
  uploadFile,
  fileUrl,
  fieldError,
  busy,
} from "./shared.js";

import { bindVacancyPreview, renderVacancy } from "../jobs/static/jobs/vacancy-detail.mjs";
import { mountEmployerPicker } from "../jobs/static/jobs/employer-picker.mjs";
import { mountEmployerAbout } from "../jobs/static/jobs/employer-about.mjs";
import { mountVacancyPaste } from "../jobs/static/jobs/vacancy-paste.mjs";
import { mascotImage } from "/static/mascot.js";

const choices = {
  kind: { job: "Работа", internship: "Стажировка" },
  employment: { full: "Полная", part: "Частичная" },
  work_format: { office: "Офис", remote: "Удалённо", hybrid: "Гибрид" },
  channel: { telegram: "Telegram", email: "Электронная почта", form: "Внешняя форма" },
  sort: { new: "Сначала новые", old: "Сначала ранние", deadline: "По сроку окончания" },
  approval: { pending: "На рассмотрении", approved: "Одобрено", rejected: "Отклонено", partner: "Партнёры" },
};
const sortKeys = ["q", "kind", "employment", "work_format", "skill", "sort", "page"];
const filterLabels = {
  q: "Поиск",
  skill: "Навык",
  kind: "Тип",
  employment: "Занятость",
  work_format: "Формат",
};
const validId = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const escape = (value) => html(String(value ?? ""));
const box = (content) => `<div class="tj-workspace">${content}</div>`;
const btn = (label, path, secondary = false) =>
  `<a class="tn-btn${secondary ? " tn-btn--secondary" : ""}" href="${escape(path)}">${escape(label)}</a>`;
const back = (text, path) => `<a class="tj-back tn-link" href="${escape(path)}">${escape(text)}</a>`;
const heading = (title, action = "") => `<div class="tj-heading"><h1>${escape(title)}</h1>${action}</div>`;
const empty = (title, body, action = "", pose = "") => {
  const copy = `<h2>${escape(title)}</h2><p>${escape(body)}</p>${action}`;
  if (!pose) return `<div class="tj-empty">${copy}</div>`;
  return `<div class="tj-empty tn-mascot-state"><div class="tn-mascot-copy">${copy}</div>${mascotImage(pose)}</div>`;
};
const sections = (title, contents) =>
  `<section class="form-section"><h2>${escape(title)}</h2><div class="form-section-fields">${contents}</div></section>`;
const skillTags = (list = []) =>
  list.length ? `<ul class="tj-tags">${list.map((s) => `<li>${escape(s.name)}</li>`).join("")}</ul>` : "";
const errBox = '<div class="tj-global-error" data-form-errors data-form-feedback role="alert" hidden></div>';
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Almaty" }).format(new Date());
const dateLabel = (value) =>
  new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value + "T12:00:00Z"));
const later = (value, days) => {
  const d = new Date(value + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const pageNum = (params) => Math.min(100000, Math.max(1, parseInt(params.get("page"), 10) || 1));
const uri = (base, params) => `${base}${String(params) ? "?" + params : ""}`;
const qp = () => new URLSearchParams(location.search);

async function rpc(name, params = {}) {
  const { data, error } = await sb.rpc(name, params);
  if (error) throw error;
  return data;
}
function safeWeb(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}
function field(
  name,
  label,
  value = "",
  { type = "text", required = false, max, items, help = "", extra = "" } = {},
) {
  const id = "tj-" + name;
  const attrs = `id="${id}" name="${name}" class="tn-input" ${required ? "required" : ""} ${max ? `maxlength="${max}"` : ""} aria-describedby="${id}-error${help ? " " + id + "-hint" : ""}" ${extra}`;
  let control;
  if (items)
    control = `<select ${attrs}><option value="">${required ? "Выберите вариант" : "Все"}</option>${Object.entries(
      items,
    )
      .map(([k, v]) => `<option value="${escape(k)}" ${k === value ? "selected" : ""}>${escape(v)}</option>`)
      .join("")}</select>`;
  else if (type === "textarea") control = `<textarea ${attrs} rows="4">${escape(value)}</textarea>`;
  else control = `<input type="${type}" ${attrs} value="${escape(value)}">`;
  return `<div class="form-field"><label for="${id}">${escape(label)}</label>${control}${help ? `<small id="${id}-hint">${escape(help)}</small>` : ""}<span class="tn-error" id="${id}-error" hidden></span></div>`;
}
function fieldProblem(form, key, text) {
  if (key === "employer_id" && form.querySelector("[data-employer-picker]")) key = "new_employer";
  const control = form.elements.namedItem(key);
  const error = form.querySelector("#tj-" + key + "-error");
  if (!control || !error) return false;
  error.hidden = false;
  error.textContent = text;
  control.setAttribute("aria-invalid", "true");
  control.focus();
  return true;
}
function cleanErrors(form) {
  form.querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
  form.querySelectorAll(".tn-error,[data-form-errors]").forEach((n) => {
    n.hidden = true;
    n.textContent = "";
  });
}
function validation(form) {
  cleanErrors(form);
  for (const node of form.elements) {
    if (node.willValidate && !node.validity.valid) {
      let msg = node.validity.valueMissing ? "Заполните это поле." : "Проверьте введённое значение.";
      if (node.tagName === "SELECT") msg = "Выберите один из вариантов.";
      if (node.type === "url") msg = "Введите полный адрес с https:// или http://.";
      if (node.type === "date") msg = "Укажите подходящую дату.";
      if (node.validity.customError) msg = node.validationMessage;
      if (fieldProblem(form, node.name, msg)) return false;
      node.reportValidity();
      return false;
    }
  }
  return true;
}
function errorMessage(err) {
  const message = String(err?.message || "");
  return /[а-яё]/i.test(message)
    ? message
    : "Не удалось выполнить запрос. Проверьте соединение и попробуйте ещё раз.";
}
function handleError(form, error) {
  const msg = errorMessage(error);
  if (/^[a-z_]+$/.test(error?.details || "") && fieldProblem(form, error.details, msg)) return;
  fieldError(form, new Error(msg));
  const box = form.querySelector("[data-form-errors]");
  if (box) {
    box.hidden = false;
    box.textContent = msg;
    if (error?.details === "vacancy_changed") {
      const link = document.createElement("a");
      link.href = location.href;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Открыть актуальную версию";
      box.append(" ", link);
    }
  }
}
function submit(form, callback) {
  form.addEventListener("input", event => {
    const control = event.target;
    if (control.getAttribute("aria-invalid") !== "true" || !control.validity?.valid) return;
    control.removeAttribute("aria-invalid");
    const error = form.querySelector("#tj-" + control.name + "-error");
    if (error) { error.hidden = true; error.textContent = ""; }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!validation(form)) return;
    const values = new FormData(form);
    await busy(form, async () => {
      try {
        await callback(values);
      } catch (error) {
        handleError(form, error);
      }
    });
  });
}
const formData = (fd) =>
  Object.fromEntries([...fd].filter(([, v]) => typeof v === "string").map(([k, v]) => [k, v.trim()]));
function stateLabel(job) {
  if (job.hidden) return "Скрыта университетом";
  if (job.state === "published" && job.deadline < today()) return "Срок истёк";
  return { draft: "Черновик", published: "Опубликована", closed: "Закрыта" }[job.state];
}
function logo(company) {
  if (company.logo_id)
    return `<img class="tj-logo" src="${escape(fileUrl(company.logo_id))}" width="44" height="44" alt="">`;
  return `<span class="tj-initials" aria-hidden="true">${escape((company.employer || company.name || "").slice(0, 2).toLocaleUpperCase("ru"))}</span>`;
}
function pagination(base, params, number, size, total) {
  if (total <= size && number === 1) return "";
  const last = Math.max(1, Math.ceil(total / size));
  const link = (n, title) => {
    const p = new URLSearchParams(params);
    p.set("page", n);
    return back(title, uri(base, p));
  };
  return `<nav class="tj-pager" aria-label="Страницы выдачи">${number > 1 ? link(number - 1, "Назад") : ""}<span>Страница ${number} из ${last}</span>${number < last ? link(number + 1, "Далее") : ""}</nav>`;
}
function listParams() {
  const input = qp(),
    params = new URLSearchParams();
  for (const key of sortKeys) if (input.get(key)) params.set(key, input.get(key).slice(0, 150));
  return params;
}
function boardRpc(p) {
  return rpc("tn_jobs", {
    p_query: p.get("q") || "",
    p_kind: p.get("kind") || "",
    p_employment: p.get("employment") || "",
    p_format: p.get("work_format") || "",
    p_skill: p.get("skill") || "",
    p_sort: p.get("sort") || "new",
    p_page: pageNum(p),
  });
}
function jobCard(job, detailPath, actions = "") {
  const meta = [
    choices.kind[job.kind],
    choices.employment[job.employment],
    choices.work_format[job.work_format],
    job.city,
    job.salary,
  ].filter(Boolean);
  return `<article class="tj-card" id="vacancy-${escape(job.id)}"><div class="tj-brand">${logo(job)}<span>${escape(job.employer)}</span></div><h2><a href="${escape(detailPath)}">${escape(job.title)}</a></h2><div class="tj-meta">${escape(meta.join(" · "))}</div>${skillTags(job.skills)}<small>${actions ? escape(stateLabel(job)) + " · " : ""}До ${escape(dateLabel(job.deadline))}</small>${actions}</article>`;
}
function filters(p) {
  return Object.entries(filterLabels)
    .filter(([key]) => p.get(key))
    .map(([key, title]) => {
      const next = new URLSearchParams(p),
        val = p.get(key);
      next.delete(key);
      next.delete("page");
      return `<a class="tj-chip" href="${escape(uri("/jobs/", next))}" aria-label="${escape("Снять условие " + title + " " + (choices[key]?.[val] || val))}">${escape(title + " · " + (choices[key]?.[val] || val))} <span aria-hidden="true">×</span></a>`;
    })
    .join("");
}
function boardList(p, result) {
  const items = result.items
    .map((job) => {
      const query = new URLSearchParams(p);
      query.set("source", "board");
      return jobCard(job, uri("/jobs/" + job.id + "/", query));
    })
    .join("");
  const chips = filters(p);
  let listing = `<div class="tj-grid">${items}</div>`;
  if (!result.total) {
    listing = chips
      ? empty("Вакансий по такому запросу нет", "Попробуйте другую должность или снимите фильтры.", back("Сбросить фильтры", "/jobs/"), "search")
      : empty("Активных вакансий пока нет", "Предложения появятся здесь после публикации.", "", "empty");
  }
  return `<div class="tj-chips">${chips}</div><p class="tj-count" aria-live="polite">Вакансий найдено: ${result.total}</p>${listing}${pagination("/jobs/", p, pageNum(p), 12, result.total)}`;
}
function debounceSuggestions(input, provider, render) {
  let timer,
    seq = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const current = ++seq;
    timer = setTimeout(async () => {
      try {
        const rows = await provider(input.value);
        if (current === seq && input.isConnected) render(rows);
      } catch {
        /* Typed search remains available. */
      }
    }, 200);
  });
}
async function board(current = () => true) {
  const p = listParams(),
    snapshot = location.href,
    result = await boardRpc(p);
  if (!current() || location.href !== snapshot) return;
  const makeSelect = (key, title) => field(key, title, p.get(key) || "", { items: choices[key] });
  showPage(
    "Вакансии",
    box(
      heading("Вакансии и стажировки") +
        `<form class="tj-search" id="tj-board" role="search">
    <div class="tj-toolbar">${field("q", "Должность, компания или навык", p.get("q") || "", { type: "search", max: 150, extra: 'placeholder="Например, аналитик"' })}<button class="tn-btn" type="submit">Найти</button></div>
    <details><summary>Фильтры и сортировка</summary><div class="tj-filter-grid">${makeSelect("kind", "Тип предложения")}${makeSelect("employment", "Занятость")}${makeSelect("work_format", "Формат")}${field("skill", "Навык", p.get("skill") || "", { type: "search", max: 150, extra: 'list="tj-skills-list"' })}<datalist id="tj-skills-list"></datalist>
      ${field("sort", "Сортировка", p.get("sort") || "new", { required: true, items: choices.sort })}</div></details>${errBox}</form><div id="tj-results">${boardList(p, result)}</div>`,
    ),
  );
  const anchor = location.hash.slice(1);
  if (!current.refresh && /^vacancy-[a-f0-9-]{36}$/i.test(anchor)) document.getElementById(anchor)?.scrollIntoView();
  const form = document.querySelector("#tj-board");
  const details = form.querySelector("details");
  details.addEventListener("keydown", event => {
    if (event.key === "Escape" && details.open) {
      event.preventDefault();
      details.open = false;
      details.querySelector("summary").focus();
    }
  });
  debounceSuggestions(
    form.elements.skill,
    (q) => rpc("tn_search_skills", { p_query: q, p_limit: 12 }),
    (rows) =>
      (form.querySelector("datalist").innerHTML = rows
        .map((s) => `<option value="${escape(s.name)}"></option>`)
        .join("")),
  );
  submit(form, async (fd) => {
    const next = new URLSearchParams();
    for (const [key, val] of fd)
      if (String(val).trim() && !(key === "sort" && val === "new")) next.set(key, String(val).trim());
    const results = await boardRpc(next);
    if (!form.isConnected) return;
    history.pushState({}, "", uri("/jobs/", next));
    window.TalantWorkspace?.urlChanged();
    document.querySelector("#tj-results").innerHTML = boardList(next, results);
  });
}

window.addEventListener("popstate", () => {
  if (!window.TalantWorkspace && document.getElementById("tj-board")) {
    board().catch(error => notify(errorMessage(error), { type: "error", id: "jobs-board" }));
  }
});

async function manage(role, current) {
  const p = qp();
  if (!["company", "university"].includes(role)) return unavailable();
  const [result, company] = await Promise.all([
    rpc("tn_jobs", { p_scope: "manage", p_page: pageNum(p) }),
    role === "company" ? rpc("tn_companies", { p_mode: "mine" }).then((res) => res.items[0]) : null,
  ]);
  if (!current()) return;
  const canCreate = role === "university" || company;
  const action = canCreate
    ? btn("Создать вакансию", "/jobs/create/")
    : btn("Заполнить профиль компании", "/jobs/company/");
  const cards = result.items
    .map((j) => {
      const actions = [];
      const command = (key, label) =>
        `<button class="tn-btn tn-btn--secondary" type="submit" name="cmd" value="${key}">${label}</button>`;
      if (j.can_edit) {
        actions.push(
          btn("Редактировать", "/jobs/" + j.id + "/edit/", true),
          btn("Продлить", "/jobs/" + j.id + "/extend/", true),
        );
        if (j.state === "published") actions.push(command("close", "Закрыть"));
        else if (!j.hidden && (role === "university" || company?.approval === "approved"))
          actions.push(command("publish", "Опубликовать"));
      }
      if (role === "university")
        actions.push(j.hidden ? command("restore", "Отменить скрытие") : command("hide", "Скрыть"));
      return jobCard(
        j,
        "/jobs/" + j.id + "/?source=manage",
        actions.length ? `<form class="tj-actions" data-job="${j.id}">${actions.join("")}</form>` : "<small>Разместил университет</small>",
      );
    })
    .join("");
  const info =
    role === "company" && company?.approval !== "approved" && company
      ? `<p class="tj-notice">${escape(choices.approval[company.approval])}. Вы можете готовить черновики. Публикация доступна после одобрения.</p>`
      : "";
  showPage(
    "Управление вакансиями",
    box(
      heading(role === "company" ? "Мои вакансии" : "Вакансии", result.total ? action : "") +
        info +
        (result.total
          ? `<div class="tj-grid">${cards}</div>`
          : empty(
              "Здесь появятся ваши вакансии",
              canCreate ? "Подготовьте первый черновик с задачами, условиями и способом отклика." : "Заполните профиль компании, чтобы создать первую вакансию.",
              action, canCreate ? "apply" : "welcome",
            )) +
        pagination("/jobs/manage/", p, pageNum(p), 12, result.total),
    ),
  );
  for (const form of document.querySelectorAll("form[data-job]")) {
    bindCardCommands(form, () => manage(role, () => form.isConnected), async action => {
      await rpc("tn_job_action", { p_id: form.dataset.job, p_action: action });
      return {
        close: "Вакансия закрыта.",
        publish: "Вакансия опубликована.",
        hide: "Вакансия скрыта.",
        restore: "Скрытие отменено.",
      }[action];
    });
  }
}

function bindCardCommands(form, refresh, commit) {
  const id = form.closest("article").id;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = event.submitter;
    if (!button || form.getAttribute("aria-busy") === "true") return;
    const startURL = location.href;
    const activeHere = form.contains(document.activeElement) || document.activeElement === document.body;
    const restoreFocus = () => {
      const card = document.getElementById(id);
      return button.isConnected ? button : card?.querySelector("form button") || card?.querySelector("h2 a") ||
        document.querySelector("#tj-companies input") || document.getElementById("main");
    };
    await busy(form, async () => {
      let message;
      try {
        message = await commit(button.value);
      } catch (error) {
        if (form.isConnected) notify(errorMessage(error), { id, type: "error", restoreFocus });
        return;
      }
      if (!form.isConnected) return;
      try {
        await refresh();
        if (location.href !== startURL) return;
        notify(message, { id, restoreFocus });
      } catch {
        if (!form.isConnected) return;
        notify(message + " Обновите страницу, чтобы увидеть изменения.", {
          id, type: "warning", restoreFocus,
          action: { label: "Обновить", onClick: () => location.reload() },
        });
      }
    });
    if (location.href === startURL && activeHere && document.activeElement === document.body) restoreFocus()?.focus({ preventScroll: true });
  });
}

async function getJob(id) {
  return (await rpc("tn_jobs", { p_scope: "detail", p_id: id })).items[0];
}
async function detail(id, role, current) {
  const job = await getJob(id);
  if (!current()) return;
  if (!job) return unavailable();
  const params = listParams(),
    source = qp().get("source");
  const backPath =
    source === "board" || (source !== "manage" && !job.can_edit && role !== "university")
      ? uri("/jobs/", params) + "#vacancy-" + id
      : "/jobs/manage/";
  const content = renderVacancy({
    ...job,
    logo_url: job.logo_id ? fileUrl(job.logo_id) : "",
    state_label: stateLabel(job),
  }, {editUrl: job.can_edit ? "/jobs/" + id + "/edit/" : ""});
  showPage(job.title, box(back("К списку вакансий", backPath) + content));
}

function bindDirty(form, status, reset) {
  const note = form.querySelector("[data-dirty-note]");
  function changed() {
    note.textContent = "Есть несохранённые изменения";
    reset.hidden = false;
  }
  form.addEventListener("input", changed);
  form.addEventListener("change", changed);
  reset.addEventListener("click", async () => {
    await status();
    notify("Изменения отменены.", { type: "info" });
  });
}
function editorActions(label, cancelPath, preview = false) {
  return `<div class="tj-actions tj-save"><small data-dirty-note role="status"></small><button type="button" data-revert class="tn-btn tn-btn--secondary" hidden>Отменить изменения</button>${cancelPath ? back("К списку", cancelPath) : ""}${preview ? '<button type="button" class="tn-btn tn-btn--secondary" data-vacancy-preview>Предпросмотр</button>' : ""}<button type="submit" class="tn-btn">${escape(label)}</button></div>`;
}
function logoControls(company) {
  return `<div class="tj-logo-editor"><div id="tj-logo-preview">${logo(company || {})}</div><div class="form-field"><label for="tj-logo">Логотип компании</label><input id="tj-logo" name="logo" type="file" accept="image/jpeg,image/png,image/webp" aria-describedby="tj-logo-error tj-logo-help"><small id="tj-logo-help">JPEG, PNG или WebP, до 10 МБ.</small><span class="tn-error" id="tj-logo-error" hidden></span>
  <label class="tj-inline" ${company?.logo_id ? "" : "hidden"}><input type="checkbox" name="remove_logo">Удалить текущий логотип</label></div></div>`;
}
function bindLogo(form, company) {
  let url;
  const input = form.elements.logo,
    checkbox = form.elements.remove_logo,
    preview = form.querySelector("#tj-logo-preview");
  const reset = () => {
    if (url) URL.revokeObjectURL(url);
    url = null;
    preview.innerHTML = logo(checkbox?.checked ? { name: company?.name } : company || {});
  };
  checkbox?.addEventListener("change", () => {
    input.value = "";
    input.setCustomValidity("");
    input.removeAttribute("aria-invalid");
    form.querySelector("#tj-logo-error").hidden = true;
    reset();
  });
  input.addEventListener("change", () => {
    reset();
    input.setCustomValidity("");
    input.removeAttribute("aria-invalid");
    form.querySelector("#tj-logo-error").hidden = true;
    if (!input.files.length) return;
    const file = input.files[0];
    if (!["image/png", "image/webp", "image/jpeg"].includes(file.type) || file.size > 10485760) {
      input.setCustomValidity("Загрузите JPEG, PNG или WebP до 10 МБ.");
      fieldProblem(form, "logo", input.validationMessage);
      return;
    }
    input.setCustomValidity("");
    const err = form.querySelector("#tj-logo-error");
    err.hidden = true;
    input.removeAttribute("aria-invalid");
    if (checkbox) checkbox.checked = false;
    url = URL.createObjectURL(file);
    const img = new Image(64, 64);
    img.alt = "Предпросмотр логотипа";
    img.className = "tj-logo";
    img.src = url;
    img.onload = () => URL.revokeObjectURL(img.src);
    preview.replaceChildren(img);
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
}
const companyPath = (id, action) => `/jobs/companies/${id}/${action}/`;
const vacancyFor = (id) => "/jobs/create/?company=" + encodeURIComponent(id);
const expiryLabel = (value) => new Intl.DateTimeFormat("ru-RU", {
  day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Almaty",
}).format(new Date(value));

function invitationsPanel(invites, company) {
  if (!invites.length) return "";
  const rows = invites.map(invite => `<li><div><strong>${escape(invite.employer)}</strong>
    <small>Приглашение действительно до ${escape(expiryLabel(invite.expires_at))}</small></div>
    ${company ? "" : `<form data-accept-invite="${escape(invite.id)}">${errBox}<button type="submit" class="tn-btn">Принять приглашение</button></form>`}</li>`).join("");
  return `<section class="tj-card tj-team-panel"><h2>Приглашения от университета</h2>
    <p>${company ? "Вы уже представляете компанию. Для перехода попросите университет отключить прежний доступ." : "Примите приглашение, чтобы работать с профилем и вакансиями компании."}</p>
    <ul class="tj-team-list">${rows}</ul></section>`;
}

async function companyProfile(role, staff, current, editId = null) {
  if (role !== (staff ? "university" : "company")) return unavailable();
  const [companies, invites] = await Promise.all([
    staff ? (editId ? rpc("tn_companies", {p_employer: editId}) : null) : rpc("tn_companies", {p_mode: "mine"}),
    staff ? [] : rpc("tn_my_company_invites"),
  ]);
  if (!current()) return;
  const company = companies?.items[0];
  if (editId && !company) return unavailable();
  const id = company?.id || crypto.randomUUID();
  const title = staff ? (editId ? "Редактировать компанию" : "Создать компанию") : "Профиль компании";
  const titleAction = editId ? back("Представители", companyPath(id, "team")) : "";
  const info = staff ? (editId ? "" : "<p>После создания можно разместить вакансию или пригласить представителя компании.</p>") :
    company ? `<div class="tj-notice"><strong>${escape(choices.approval[company.approval])}</strong><p>${{
      approved:"Вы можете публиковать вакансии для студентов.", pending:"Университет проверяет заявку. Уже можно готовить черновики вакансий.",
      rejected:"Обновите сведения и сохраните профиль для повторного рассмотрения.",
    }[company.approval]}</p></div>` : invites.length ? "" : `<div class="tn-mascot-state tn-mascot-state--compact"><div class="tn-mascot-copy"><p>Укажите данные компании для проверки университетом.</p></div>${mascotImage("welcome")}</div>`;
  const editor = `<form id="tj-company" class="tj-editor" novalidate>${errBox}${sections("О компании", logoControls(company)
    + field("name", "Название компании", company?.name, {required: true, max: 150})
    + field("description", "Краткое описание", company?.description, {required: !editId, max: 2000, type: "textarea", help: "Студенты увидят это описание в вакансиях компании."}))}
    ${sections("Контакты", field("website", "Сайт", company?.website, {type: "url", max: 500, extra: 'placeholder="https://"'})
      + field("contact", "Контакт представителя", company?.contact, {required: !editId, max: 250, help: "Доступен сотрудникам университета."}))}
    ${editorActions(staff && !editId ? "Создать компанию" : "Сохранить изменения", staff ? "/jobs/companies/" : "")}</form>`;
  showPage(title, box((staff ? back("К списку компаний", "/jobs/companies/") : "") + heading(title, titleAction) + info
    + invitationsPanel(invites, company)
    + (!company && invites.length ? `<details class="tj-alternate"><summary>Зарегистрировать другую компанию</summary>${editor}</details>` : editor)));
  for (const accept of document.querySelectorAll("[data-accept-invite]")) {
    submit(accept, async () => {
      await rpc("tn_accept_company_invite", {p_id: accept.dataset.acceptInvite});
      if (accept.isConnected) navigate("/jobs/company/", "Приглашение принято. Компания подключена.");
    });
  }
  const form = document.querySelector("#tj-company");
  bindDirty(form, () => companyProfile(role, staff, () => form.isConnected, editId), form.querySelector("[data-revert]"));
  bindLogo(form, company);
  let uploaded, uploadedId;
  submit(form, async fd => {
    const payload = formData(fd), file = form.elements.logo.files[0];
    if (file && uploaded !== file) {
      try {
        uploadedId = await uploadFile(file, "logo");
        uploaded = file;
      } catch (error) {
        fieldProblem(form, "logo", errorMessage(error));
        return;
      }
    }
    if (company) {
      const patch = {};
      for (const key of ["name", "description", "website", "contact"]) {
        if (payload[key] !== (company[key] || "")) patch[key] = payload[key];
      }
      if (file || fd.has("remove_logo")) patch.logo_id = file ? uploadedId : null;
      await rpc(staff ? "tn_update_company" : "tn_patch_own_company", {p_employer: id, p_data: patch});
    } else {
      payload.logo_id = file ? uploadedId : null;
      await rpc("tn_save_employer", {p_id: id, p_data: payload, p_partner: staff});
    }
    if (form.isConnected) navigate(staff ? "/jobs/companies/#employer-" + id : "/jobs/company/",
      staff && !editId ? "Компания создана." : "Данные компании сохранены.");
  });
}

async function companyTeam(id, role, current) {
  if (role !== "university") return unavailable();
  const [companies, team] = await Promise.all([
    rpc("tn_companies", {p_employer: id}), rpc("tn_company_team", {p_employer: id}),
  ]);
  if (!current()) return;
  const company = companies.items[0];
  if (!company) return unavailable();
  const rows = (items, pending) => items.map(row => `<li><div><strong>${escape(row.email)}</strong>
    ${pending ? `<small>Действует до ${escape(expiryLabel(row.expires_at))}</small>` : ""}</div>
    <form data-team-action="${pending ? "cancel" : "remove"}" data-id="${escape(row.id)}">${errBox}
    <button type="submit" class="tn-btn tn-btn--secondary">${pending ? "Отозвать" : "Отключить"}</button></form></li>`).join("");
  const panel = (label, items, pending, emptyMessage) => `<section class="tj-card tj-team-panel"><h2>${label}</h2>
    ${items.length ? `<ul class="tj-team-list">${rows(items, pending)}</ul>` : `<p class="tj-meta">${emptyMessage}</p>`}</section>`;
  showPage("Представители", box(back("К списку компаний", "/jobs/companies/") +
    heading("Представители", btn("Создать вакансию", vacancyFor(id), true)) +
    `<div class="tj-brand tj-team-brand">${logo(company)}<strong>${escape(company.name)}</strong></div>
    <form id="tj-invite" class="tj-card tj-team-panel" novalidate>${errBox}<h2>Пригласить представителя</h2>
    ${field("email", "Рабочая почта представителя", "", {type: "email", max: 254, required: true,
      help: "Попросите представителя войти или зарегистрироваться как компания с этой почтой. Приглашение появится в разделе «Профиль компании»."})}
    <button type="submit" class="tn-btn">Пригласить</button></form>` +
    panel("Подключённые представители", team.members, false, "Пока никто не подключён.") +
    panel("Ожидают ответа", team.invites, true, "Открытых приглашений нет.")));
  const invite = document.querySelector("#tj-invite");
  const reload = message => navigate(companyPath(id, "team"), message);
  submit(invite, async fd => {
    await rpc("tn_invite_representative", {p_employer: id, p_email: fd.get("email").trim()});
    if (invite.isConnected) reload("Приглашение создано.");
  });
  for (const form of document.querySelectorAll("[data-team-action]")) {
    submit(form, async () => {
      const cancel = form.dataset.teamAction === "cancel";
      const email = form.closest("li").querySelector("strong").textContent;
      if (!window.confirm(cancel ? `Отозвать приглашение для ${email}?` : `Отключить ${email} от компании «${company.name}»?`)) return;
      if (cancel) await rpc("tn_cancel_company_invite", {p_id: form.dataset.id});
      else await rpc("tn_remove_representative", {p_employer: id, p_user: form.dataset.id});
      if (form.isConnected) reload(cancel ? "Приглашение отозвано." : "Доступ представителя отключён.");
    });
  }
}

function companyCard(company) {
  const {id, partner, approval} = company;
  const name = escape(company.name);
  const status = partner ? "Партнёр университета" : escape(choices.approval[approval]);
  const description = escape(company.description);
  const contact = escape(company.contact);
  const website = safeWeb(company.website);
  const siteLink = website ? `<a href="${escape(website)}" target="_blank" rel="noopener noreferrer">Сайт компании</a>` : "";
  const decisions = partner ? "" : `<form class="company-card__decisions" data-employer="${id}">
    ${approval !== "approved" ? '<button type="submit" name="decision" value="approved">Одобрить</button>' : ""}
    ${approval !== "rejected" ? '<button type="submit" name="decision" value="rejected">Отклонить</button>' : ""}
  </form>`;
  return `<article id="employer-${id}" class="company-card" aria-labelledby="company-name-${id}">
    <header class="company-card__head">${logo(company)}<h2 id="company-name-${id}"><button type="button" class="company-card__open" popovertarget="company-info-${id}" aria-haspopup="dialog"><span>${name}</span><span class="company-card__arrow" aria-hidden="true">›</span></button></h2></header>
    <div class="company-card__status"><strong>${status}</strong>${decisions}</div>
    <p class="company-card__summary">${description}</p>
    <div class="company-card__meta">${contact ? `<p class="company-card__contact"><small>Контакт представителя</small><span>${contact}</span></p>` : ""}${siteLink}</div>
    <div class="company-card__actions">${back("Редактировать", companyPath(id, "edit"))}${back("Представители", companyPath(id, "team"))}${btn("Создать вакансию", vacancyFor(id), true)}</div>
    <div class="company-info" id="company-info-${id}" popover="auto" role="dialog" aria-labelledby="company-info-title-${id}">
      <header><h2 id="company-info-title-${id}">${name}</h2><button class="company-info__close" type="button" popovertarget="company-info-${id}" popovertargetaction="hide" aria-label="Закрыть" autofocus>×</button></header>
      <p class="company-info__status">${status}</p>
      ${description ? `<p class="company-info__text">${description}</p>` : ""}
      ${contact ? `<p class="company-info__text"><strong>Контакт представителя</strong><br>${contact}</p>` : ""}${siteLink}
    </div>
  </article>`;
}

function companySearch(query, status) {
  const statuses = {"": "Все статусы", ...choices.approval};
  const options = Object.entries(statuses).map(([value, label]) =>
    `<label><input type="radio" name="status" value="${value}"${value === status ? " checked" : ""}><span>${escape(label)}</span></label>`
  ).join("");
  const applied = new URLSearchParams();
  if (query) applied.set("q", query);
  if (status) applied.set("status", status);
  const chips = [...applied].map(([key, value]) => {
    const rest = new URLSearchParams(applied);
    rest.delete(key);
    const label = escape(key === "status" ? statuses[value] : value);
    return `<a class="catalog-chip" aria-label="Снять условие «${label}»" href="${escape(uri("/jobs/companies/", rest))}">${label} <span aria-hidden="true">×</span></a>`;
  }).join("");
  return `<form id="tj-companies" method="get" role="search" aria-label="Поиск компаний">
    <div class="toolbar">
      <label class="catalog-query"><span>Название компании</span><input id="company-name" type="search" name="q" value="${escape(query)}" placeholder="Например, Oki" maxlength="150" autocomplete="off"></label>
      <button class="catalog-filter-button" type="button" aria-controls="company-filters" aria-expanded="false"><span class="catalog-filter-icon" aria-hidden="true"></span>Фильтры<span class="catalog-badge">${status ? "1" : ""}</span></button>
      <button type="submit" class="catalog-submit">Найти</button>
    </div>
    <div id="company-filters" class="catalog-panel" hidden><fieldset><legend>Статус компании</legend><div class="catalog-choices">${options}</div></fieldset></div>
  </form>${chips ? `<div class="catalog-active" aria-label="Применённые условия">${chips}<a class="catalog-reset" href="/jobs/companies/#company-name">Сбросить всё</a></div>` : ""}`;
}

async function companies(role, current) {
  if (role !== "university") return unavailable();
  const p = qp();
  const query = (p.get("q") || "").trim().slice(0, 150);
  const status = Object.hasOwn(choices.approval, p.get("status")) ? p.get("status") : "";
  const result = await rpc("tn_companies", { p_status: status, p_search: query, p_page: pageNum(p) });
  if (!current()) return;
  const createAction = btn("Создать компанию", "/jobs/companies/partners/new/");
  const filtered = Boolean(status || query);
  const noun = {one: "компания", few: "компании", many: "компаний"}[new Intl.PluralRules("ru").select(result.total)] || "компаний";
  let listing = `<div class="company-grid">${result.items.map(companyCard).join("")}</div>`;
  if (!result.total) {
    listing = filtered
      ? empty("Компании не найдены", "Попробуйте другое название или статус.", back("Сбросить фильтры", "/jobs/companies/"), "search")
      : empty("Компаний пока нет", "Добавьте первого партнёра, чтобы разместить вакансию от его имени.", createAction, "welcome");
  }
  showPage(
    "Компании",
    `<section class="tj-workspace" id="company-directory">
      ${heading("Компании", result.total || filtered ? createAction : "")}
      ${companySearch(query, status)}
      <header class="catalog-results-header"><h2>Результаты поиска</h2><span class="catalog-count" role="status">${result.total} ${noun}</span></header>
      ${listing}${pagination("/jobs/companies/", p, pageNum(p), 40, result.total)}
    </section>`,
  );
  const form = document.querySelector("#tj-companies");
  window.TalantCatalogFilters.mount(form);
  submit(form, async (fd) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(formData(fd))) if (value) next.set(key, value);
    await navigate(uri("/jobs/companies/", next));
  });
  for (const controls of document.querySelectorAll("form[data-employer]")) {
    bindCardCommands(controls, () => companies(role, () => controls.isConnected), async decision => {
      await rpc("tn_review_employer", { p_id: controls.dataset.employer, p_approval: decision });
      return decision === "approved" ? "Заявка одобрена." : "Заявка отклонена.";
    });
  }
}

async function jobEditor(id, role, current) {
  if (!["company", "university"].includes(role)) return unavailable();
  const university = role === "university";
  const presetId = university && !id ? qp().get("company") : null;
  if (presetId !== null && !validId.test(presetId)) return unavailable();
  const [job, employers] = await Promise.all([
    id ? getJob(id) : null,
    university
      ? (presetId ? rpc("tn_companies", {p_mode: "list", p_employer: presetId}) : null)
      : rpc("tn_companies", {p_mode: "mine"}),
  ]);
  if (!current()) return;
  if (id && !job?.can_edit) return unavailable();
  let employer = university && job
    ? {id: job.employer_id, name: job.employer, description: job.employer_description,
        website: job.employer_website, logo_id: job.logo_id}
    : employers?.items[0];
  if (presetId && !employer) return unavailable();
  if (!university && !employer) {
    return navigate("/jobs/company/", "Перед созданием вакансии заполните профиль компании.", "info");
  }
  const data = job || {},
    title = id ? "Редактирование вакансии" : "Новая вакансия",
    requestId = id || crypto.randomUUID();
  const mandatory = { required: true },
    select = (name, label) => field(name, label, data[name], { items: choices[name], required: true });
  const orgBlock = university
    ? `<div class="form-field" data-employer-picker>
        <label for="tj-new_employer">Компания</label>
        <input type="text" id="tj-new_employer" class="tn-input" name="new_employer" data-employer-name required maxlength="150"
          value="${escape(employer?.name)}" aria-describedby="tj-company-hint tj-new_employer-error" autocomplete="off">
        <input type="hidden" name="employer_id" data-employer-id value="${escape(employer?.id)}">
        <small id="tj-company-hint">Можно указать компанию без аккаунта Talant.</small>
        <span class="tn-error" id="tj-new_employer-error" hidden></span></div>`
    : "";
  showPage(
    title,
    box(
      back("К списку вакансий", "/jobs/manage/") +
        heading(title) +
        `<form id="tj-job" class="tj-editor" novalidate>${errBox}
  ${university && !id ? '<div data-vacancy-paste></div>' : ""}
  ${sections("Вакансия", field("title", "Должность", data.title, { required: true, max: 180 }) + orgBlock + select("kind", "Тип предложения") +
    field("intro", "Коротко о роли", data.intro, {type: "textarea", max: 1200, help: "Одно-два предложения под названием вакансии."}) +
    field("company_about", "О компании", data.company_about, {type: "textarea", max: 2000, help: "Описание берётся из профиля компании. Здесь можно изменить его для этой вакансии. Очистите поле, чтобы вернуть описание из профиля."}))}
  ${sections("Задачи и требования", field("tasks", "Задачи", data.tasks, { ...mandatory, type: "textarea", max: 6000 }) + field("requirements", "Требования", data.requirements, { ...mandatory, type: "textarea", max: 6000 }) + '<div class="form-field"><span>Навыки</span><div id="tj-picker"></div></div>')}
  ${sections("Условия работы", select("employment", "Занятость") + select("work_format", "Формат") + field("city", "Город", data.city, { max: 100 }) + field("salary", "Зарплата или диапазон", data.salary, { max: 100 }) +
    field("conditions", "Подробные условия", data.conditions, {type: "textarea", max: 4000, help: "График, премии, опционы и возможные изменения формата работы."}))}
  ${sections("Отклик и публикация", select("channel", "Способ отклика") + field("destination", "Адрес для отклика", data.destination, { ...mandatory, max: 500, help: "Введите @имя в Telegram, электронную почту или полный адрес внешней формы." }) +
    field("application_notes", "Как откликнуться", data.application_notes, {type: "textarea", max: 2000, help: "Что подготовить, на каком языке заполнить форму и сколько времени это займёт."}) + field("deadline", "Окончание публикации", data.deadline || later(today(), 30), { ...mandatory, type: "date" }))}
  ${editorActions(id ? "Сохранить изменения" : "Создать черновик", "/jobs/manage/", true)}</form>`,
    ),
  );
  const form = document.querySelector("#tj-job");
  form.onsubmit = event => event.preventDefault();
  const about = mountEmployerAbout(form.elements.company_about, {
    description: employer?.description, override: data.company_about,
  });
  if (university) {
    mountEmployerPicker(form.querySelector("[data-employer-picker]"), {
      initial: employer,
      search: query => rpc("tn_employer_options", {p_query: query}),
      onChange: row => {
        employer = row;
        about.setDescription(row?.description);
      },
    });
    if (!id) mountVacancyPaste(form);
  }
  bindVacancyPreview(form, () => {
    return {
      employer: employer?.name || form.elements.new_employer?.value.trim() || "",
      company_about: about.value(),
      employer_description: employer?.description, employer_website: employer?.website,
      logo_url: employer?.logo_id ? fileUrl(employer.logo_id) : "",
      skills: Array.from(form.querySelectorAll("#tj-picker .skill-chip"), chip => chip.textContent),
    };
  });
  const requireCity = () => {
    form.elements.city.required = ["office", "hybrid"].includes(form.elements.work_format.value);
  };
  requireCity();
  form.elements.work_format.addEventListener("change", requireCity);
  const picker = await skillPicker(form.querySelector("#tj-picker"), job?.skills || []);
  let original;
  if (job) {
    original = {};
    for (const key of Object.keys(formData(new FormData(form)))) {
      if (Object.hasOwn(job, key)) original[key] = job[key];
    }
    original.employer_id = job.employer_id;
    original.skills = job.skills.map(skill => skill.id).sort();
  }
  bindDirty(form, () => jobEditor(id, role, () => form.isConnected), form.querySelector("[data-revert]"));
  submit(form, async (fd) => {
    const d = formData(fd);
    if (!university) d.employer_id = employer.id;
    if (university && d.employer_id) delete d.new_employer;
    const command = { p_id: requestId, p_data: d, p_skills: picker.value(), p_create: !id };
    if (original) command.p_original = original;
    await rpc("tn_save_job", command);
    if (!form.isConnected) return;
    navigate("/jobs/manage/", id ? "Изменения сохранены." : "Черновик вакансии создан.");
  });
}
async function extend(id, current) {
  const job = await getJob(id);
  if (!current()) return;
  if (!job?.can_edit) return unavailable();
  const base = job.deadline > today() ? job.deadline : today();
  showPage(
    "Продлить публикацию",
    box(
      back("К списку вакансий", "/jobs/manage/") +
        heading("Продлить публикацию") +
        `<p>${escape(job.title)} · Текущий срок до ${escape(dateLabel(job.deadline))}</p><form class="tj-editor" id="tj-extend" novalidate>${errBox}${field("deadline", "Новая дата окончания", later(base, 30), { required: true, type: "date", extra: `min="${job.deadline >= today() ? later(job.deadline, 1) : today()}"` })}<div class="tj-actions"><button class="tn-btn" type="submit">Продлить</button>${back("Отменить", "/jobs/manage/")}</div></form>`,
    ),
  );
  const form = document.querySelector("#tj-extend");
  submit(form, async (fd) => {
    await rpc("tn_job_action", {
      p_id: id,
      p_action: "extend",
      p_deadline: fd.get("deadline"),
      p_original_deadline: job.deadline,
    });
    if (!form.isConnected) return;
    navigate("/jobs/manage/", "Срок публикации продлён.");
  });
}
function unavailable() {
  showPage(
    "Страница недоступна",
    box(
      empty(
        "Страница недоступна",
        "Проверьте ссылку и войдите под аккаунтом с доступом.",
        back("К вакансиям", "/jobs/"),
      ),
    ),
  );
}
export async function renderJobs(path, role, current = () => true) {
  if (!current()) return;
  const route = path.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  if (route === "/jobs") return board(current);
  if (route === "/jobs/company") return companyProfile(role, false, current);
  if (route === "/jobs/companies") return companies(role, current);
  if (route === "/jobs/companies/partners/new") return companyProfile(role, true, current);
  const companyRoute = /^\/jobs\/companies\/([^/]+)\/(edit|team)$/.exec(route);
  if (companyRoute && validId.test(companyRoute[1])) {
    return companyRoute[2] === "team" ? companyTeam(companyRoute[1], role, current) : companyProfile(role, true, current, companyRoute[1]);
  }
  if (route === "/jobs/manage") return manage(role, current);
  if (route === "/jobs/create") return jobEditor(null, role, current);
  const [, prefix, id, action] = route.split("/");
  if (prefix === "jobs" && validId.test(id || "")) {
    if (!action) return detail(id, role, current);
    if (action === "edit") return jobEditor(id, role, current);
    if (action === "extend") return extend(id, current);
  }
  return unavailable();
}
