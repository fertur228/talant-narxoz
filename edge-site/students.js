import "../static/catalog-filters.js";
import { bindEntryDialogs, dialogEntryForm } from "./inline-entries.js";
import { AVATAR_ACCEPT, avatarFrame, editAvatar, validateAvatarFile } from "./avatar-editor.js";
import { mascotImage } from "/static/mascot.js";
import { bindProfileLayout, normalizeSectionOrder } from "./profile-layout.js";
import { contactAttributes, contactFields, contactHint, normalizeContacts, openInlineFields } from "./inline-profile.js";
import { isRetained, onViewRemoved } from "./view-lifetime.js";
import { createReferenceLoader } from "./reference-data.js";
import {bindMonthDates, formatEntryMonth, monthDateError, monthDateField, readMonthDates} from "../students/static/students/month-dates.mjs";
import "../students/static/students/resume-launch.js";
import { sb, html, notify, navigate, showPage, skillPicker, uploadFile, fileUrl, fieldError, humanError, busy } from "./shared.js";

const HOME = "/students/profile/";
const CATALOG = "/students/catalog/";
const statuses = { job: "Ищу работу", internship: "Ищу стажировку", none: "Пока не ищу" };
const collections = {
  projects: { title: "Проекты", kind: "project", add: "Добавить проект", all: "Показать все проекты", empty: "Проектов пока нет." },
  certificates: { title: "Сертификаты", kind: "certificate", add: "Добавить сертификат", all: "Показать все сертификаты", empty: "Сертификатов пока нет." },
  skills: { title: "Навыки", add: "Редактировать навыки", all: "Показать все навыки", empty: "Навыки пока не указаны." },
};
const sectionFields = {
  about: { title: "О себе", field: "st-bio" },
  skills: { title: collections.skills.title, field: "manual-skills" },
  contacts: { title: "Контакты", field: "st-linkedin" },
  github: { title: "Активность на GitHub", field: "st-github" },
};
const pencil = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="m14.8 5.2 4 4M3.5 20.5l4.7-1 12-12a2.85 2.85 0 0 0-4-4l-12 12z"/></svg>`;
const plus = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const sharePattern = /^[a-f\d]{64}$/;
const esc = value => html(String(value ?? ""));
const pathIs = path => location.pathname.replace(/\/+$/, "") === path.replace(/\/+$/, "");
let navigationSequence = 0;

async function rpc(name, params = {}) {
  const { data, error } = await sb.rpc(name, params);
  if (error) throw error;
  return data;
}

const referenceData = createReferenceLoader(sb, __TN_URL__);

function options(values, selected) {
  return Object.entries(values).map(([key, label]) =>
    `<option value="${esc(key)}"${key === String(selected) ? " selected" : ""}>${esc(label)}</option>`).join("");
}
function tags(skills) {
  return `<ul class="pf-tags">${skills.map(skill => `<li>${esc(skill.name)}</li>`).join("")}</ul>`;
}
function initialsFor(name) {
  return (name || "").trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toLocaleUpperCase() || "").join("") || "·";
}
function avatar(person, token = "", size = 96, previewUrl = "") {
  const cls = size < 60 ? "avatar" : "pf-avatar";
  const portrait = previewUrl || person.avatar_id
    ? `<img class="${cls}" width="${size}" height="${size}" src="${esc(previewUrl || fileUrl(person.avatar_id, token))}" loading="lazy" alt="">`
    : `<span class="${cls}" aria-hidden="true">${esc(initialsFor(person.full_name))}</span>`;
  return avatarFrame(portrait, person.avatar_frame);
}

function media(entry, token) {
  if (entry.external_url) return `<a class="pf-link" href="${esc(entry.external_url)}" target="_blank" rel="noreferrer noopener">Открыть материал</a>`;
  if (!entry.file_id) return "";
  const pdf = entry.mime_type === "application/pdf";
  const url = esc(fileUrl(entry.file_id, token));
  const title = esc(entry.title || entry.file_name);
  const preview = pdf
    ? `<canvas data-pdf="${url}" role="img" aria-label="Первая страница PDF «${title}»" width="360" height="240"></canvas><span data-preview-status>Загрузка предпросмотра…</span>`
    : `<img src="${url}" loading="lazy" width="360" height="240" alt="Изображение «${title}»">`;
  return `<div class="pf-attachment"><a class="pf-thumbnail edge-preview" href="${url}" target="_blank" rel="noreferrer noopener" aria-label="Посмотреть ${pdf ? "PDF" : "изображение"} «${title}»">${preview}</a>
    <div class="pf-file-actions"><a class="pf-link" href="${url}" target="_blank" rel="noreferrer noopener">Посмотреть ${pdf ? "PDF" : "изображение"}</a></div></div>`;
}

function mountMedia(root = document) {
  const draw = async canvas => {
    const status = canvas.nextElementSibling;
    let task;
    try {
      const pdf = await import("pdfjs-dist/build/pdf.mjs");
      pdf.GlobalWorkerOptions.workerSrc = __TN_PDF_WORKER__;
      if (!isRetained(canvas)) return;
      task = pdf.getDocument({ url: canvas.dataset.pdf, withCredentials: true, isEvalSupported: false, useSystemFonts: true });
      const file = await task.promise;
      const first = await file.getPage(1);
      if (!isRetained(canvas)) return;
      const viewport = first.getViewport({ scale: 1 });
      const fit = first.getViewport({ scale: Math.min(720 / viewport.width, 720 / viewport.height) });
      canvas.width = Math.ceil(fit.width);
      canvas.height = Math.ceil(fit.height);
      await first.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: fit }).promise;
      status.hidden = true;
    } catch {
      canvas.hidden = true;
      status.textContent = "Предпросмотр недоступен. Открыть PDF";
    } finally {
      if (task) await task.destroy().catch(() => {});
    }
  };
  const targets = [...root.querySelectorAll("canvas[data-pdf]")];
  if (!targets.length) return;
  const observer = new IntersectionObserver(records => {
    for (const record of records) if (record.isIntersecting) {
      observer.unobserve(record.target);
      draw(record.target);
    }
  }, { rootMargin: "120px" });
  targets.forEach(canvas => {
    observer.observe(canvas);
    onViewRemoved(canvas, () => observer.unobserve(canvas));
  });
}

function entryAction(kind, entry) {
  const noun = kind === "project" ? "проект" : "сертификат";
  const label = esc(entry ? `Редактировать ${noun} «${entry.title}»` : `Добавить ${noun}`);
  return `<button type="button" class="pf-entry-action ${entry ? "pf-entry-edit" : "pf-entry-add"}" data-entry-kind="${kind}"
    ${entry ? `data-entry-id="${esc(entry.id)}"` : ""} aria-haspopup="dialog" aria-label="${label}" title="${label}">${entry ? pencil : plus}</button>`;
}

function entryHtml(entry, token, owner, full) {
  const facts = [];
  if (entry.kind === "certificate") {
    facts.push(entry.issuer);
    if (entry.issued_on) facts.push("Дата выдачи — " + formatEntryMonth(entry.issued_on));
    if (entry.expires_on) facts.push("Действителен до " + formatEntryMonth(entry.expires_on, true));
  } else {
    facts.push(entry.status === "done" ? "Завершён" : "В работе");
    const start = formatEntryMonth(entry.started_on), end = formatEntryMonth(entry.ended_on);
    if (start && end) facts.push(start + " — " + end);
    else if (start) facts.push(entry.status === "active" ? start + " — по настоящее время" : "Начало — " + start);
    else if (end) facts.push("Окончание — " + end);
  }
  const heading = full ? "h2" : "h3";
  return `<article class="pf-entry"><div class="pf-entry-heading"><${heading}>${esc(entry.title)}</${heading}>${owner ? entryAction(entry.kind, entry) : ""}</div>
    <p class="pf-meta">${facts.map(esc).join(" · ")}</p>${entry.description ? `<p class="edge-lines">${esc(entry.description)}</p>` : ""}${tags(entry.skills)}${media(entry, token)}</article>`;
}

function sectionHtml(person, section, { base, token, full, search }) {
  const meta = collections[section];
  const { count, items } = person[section];
  const fullUrl = `${base}collections/${section}/${search}`;
  let content;
  if (count) {
    content = section === "skills" ? tags(items) : items.map(entry => entryHtml(entry, token, person.owner, full)).join("");
  } else if (section === "projects" && person.owner && base === HOME) {
    content = `<div class="tn-mascot-state tn-mascot-state--compact">
      <p class="pf-meta tn-mascot-copy">Для первого проекта подойдёт курсовая работа, прототип или кейс с хакатона.</p>
      ${mascotImage("first-project")}</div>`;
  } else {
    content = `<p class="pf-meta">${meta.empty}</p>`;
  }
  const actions = [count > 0 && !full && `<a class="pf-link" href="${esc(fullUrl)}">${meta.all}</a>`,
    person.owner && section === "skills" && `<a class="pf-link" ${full ? "" : "data-open-editor"} href="${HOME}edit/#manual-skills">${meta.add}</a>`].filter(Boolean).join("");
  return `<section id="${section}" class="pf-card"><div class="pf-heading"><${full ? "h1" : "h2"}>${meta.title}${count > 0 ? ` <span class="pf-total">(${count})</span>` : ""}</${full ? "h1" : "h2"}>${meta.kind && person.owner ? entryAction(meta.kind) : ""}</div>
    ${content}
    ${actions ? `<div class="pf-actions">${actions}</div>` : ""}</section>`;
}

function sharingCard(token) {
  const url = token ? `${location.origin}/p/${token}/` : "";
  return `<section class="pf-card pf-sharing"><h2>Доступ к профилю</h2>${token
    ? `<p>Портфолио и материалы видны всем, у кого есть ссылка.</p><label class="pf-field"><span>Публичная ссылка</span><input type="url" readonly value="${esc(url)}"></label>
      <div class="pf-actions"><button type="button" class="pf-link" data-copy>Скопировать</button><a class="pf-link" href="${esc(url)}" target="_blank" rel="noreferrer">Открыть портфолио</a></div>`
    : "<p>Профиль доступен вам, университету и одобренным компаниям.</p>"}
    <form id="student-sharing"><button id="profile-sharing-switch" class="pf-toggle" type="submit" role="switch" aria-checked="${Boolean(token)}"><span aria-hidden="true"></span>Разрешить просмотр по ссылке</button></form></section>`;
}

function wireSharing(root, token, onChange) {
  root.querySelector("input[readonly]")?.addEventListener("focus", e => e.target.select());
  root.querySelector("[data-copy]")?.addEventListener("click", async () => {
    const input = root.querySelector("input[readonly]");
    try { await navigator.clipboard.writeText(input.value); notify("Ссылка скопирована.", { id: "profile-copy" }); }
    catch { input.focus(); input.select(); notify("Ссылка выделена. Скопируйте её.", { id: "profile-copy", type: "info" }); }
  });
  const form = root.querySelector("form");
  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (form.getAttribute("aria-busy") === "true") return;
    const id = "profile-sharing";
    const restoreFocus = () => document.querySelector("#student-sharing [role=switch]");
    const activeHere = form.contains(document.activeElement) || document.activeElement === document.body;
    await busy(form, async () => {
      let updated;
      try {
        updated = await rpc("tn_student_sharing", { p_enabled: !token });
      } catch (error) {
        notify(humanError(error), { id, type: "error", restoreFocus });
        return;
      }
      if (!root.isConnected) return;
      onChange(updated);
      notify(updated ? "Просмотр по ссылке разрешён." : "Доступ по прежней ссылке закрыт.", { id, restoreFocus });
    });
    if (activeHere && document.activeElement === document.body) restoreFocus()?.focus({ preventScroll: true });
  });
}

function contacts(person) {
  const mailto = address => "mailto:" + encodeURIComponent(address).replace(/%40/g, "@");
  const list = [];
  for (const [key, {label, type}] of Object.entries(contactFields)) {
    const value = person[key];
    if (!value) continue;
    let href = value;
    if (type === "tel") href = "tel:" + value.replace(/[^+0-9]/g, "");
    if (type === "email") href = mailto(value);
    list.push(`<a class="pf-link pf-contact" href="${esc(href)}"${type ? "" : ' target="_blank" rel="noreferrer noopener"'}><svg aria-hidden="true" focusable="false" viewBox="0 0 16 16"><use href="/static/assets/contact-icons.svg#${key}"></use></svg><span>${esc(type ? value : label)}</span></a>`);
  }
  if (person.university_email && person.university_email.toLowerCase() !== person.contact_email?.toLowerCase()) {
    list.unshift(`<a class="pf-link" href="${esc(mailto(person.university_email))}">Университетская почта · ${esc(person.university_email)}</a>`);
  }
  return `<section class="pf-card"><h2>Контакты</h2>${list.length ? `<div class="pf-actions">${list.join("")}</div>` : `<p class="pf-meta">Контакты пока не указаны.</p>`}</section>`;
}



function githubCard(login, student, token) {
  const query = token ? "?share=" + encodeURIComponent(token) : student ? "?student=" + encodeURIComponent(student) : "";
  return `<section class="pf-card gh-activity" data-github-activity data-url="/api/github${query}" aria-labelledby="github-activity-heading">
  <header class="gh-heading">
    <h2 id="github-activity-heading">Активность на GitHub</h2>
    <a class="gh-account" href="https://github.com/${esc(login)}" rel="noopener noreferrer" target="_blank"
       aria-label="@${esc(login)} — открыть профиль на GitHub">@${esc(login)}</a>
  </header>
  <div class="gh-message" data-activity-message hidden>
    <p role="status" data-activity-state></p>
    <button type="button" data-activity-retry hidden>Повторить загрузку</button>
  </div>
  <p class="gh-note" data-activity-fallback>Календарь доступен по ссылке на профиль GitHub.</p>
  <div class="gh-data" data-activity-content hidden>
    <div class="gh-overview">
      <p class="gh-total"><strong data-activity-total></strong> <span data-activity-unit></span></p>
      <p class="gh-range" data-activity-range></p>
    </div>
    <p class="gh-empty" data-activity-empty hidden>За этот период GitHub не показывает вкладов.</p>
    <div class="gh-plot">
      <div class="gh-weekdays" aria-hidden="true"><span>Пн</span><span>Ср</span><span>Пт</span><span>Вс</span></div>
      <div class="gh-scroll" data-activity-scroll>
        <div class="gh-days" data-activity-days role="group" aria-label="Вклады по дням" aria-describedby="github-calendar-keys"></div>
      </div>
      <span class="gh-tip" data-activity-tip aria-hidden="true" hidden></span>
    </div>
    <p class="gh-scroll-hint" data-activity-scroll-hint hidden>Прокрутите календарь вбок, чтобы увидеть другие недели.</p>
    <p class="gh-a11y" id="github-calendar-keys">Клавиши вверх и вниз выбирают соседний день, влево и вправо — соседнюю неделю. Home и End переходят к началу и концу периода.</p>
    <div class="gh-legend" aria-label="Интенсивность вкладов от меньшей к большей">
      <span>Меньше</span>
      <i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i>
      <span>Больше</span>
    </div>
    <p class="gh-note" data-activity-stale hidden></p>
  </div>
</section>`;
}
let calendarScript;
function runCalendar(root = document.querySelector("[data-github-activity]")) {
  if (!root) return;
  onViewRemoved(root, () => root.dispatchEvent(new Event("talant:dispose-calendar")));
  if (window.TalantGitHubActivity) {
    window.TalantGitHubActivity.mount(root);
    return;
  }
  if (!calendarScript) {
    calendarScript = new Promise(resolve => {
      const script = document.createElement("script");
      script.src = __TN_CALENDAR_SCRIPT__;
      script.onload = () => { script.remove(); resolve(true); };
      script.onerror = () => { script.remove(); calendarScript = null; resolve(false); };
      document.body.append(script);
    });
  }
  calendarScript.then(loaded => {
    if (loaded && isRetained(root)) window.TalantGitHubActivity.mount(root);
  });
}

function unavailable(message) {
  showPage("Портфолио недоступно", `<section class="pf-wrap"><h1>Портфолио недоступно</h1><p>${esc(message || "Проверьте адрес страницы и доступ к профилю.")}</p><a class="pf-link" href="/">На главную</a></section>`);
}

function portfolioSections(person, ctx, student) {
  const login = person.github?.split("/").pop();
  return {
    about: person.bio || person.owner
      ? `<section class="pf-card"><h2>О себе</h2>${person.bio ? `<p class="edge-lines">${esc(person.bio)}</p>` : `<a class="pf-link" data-open-editor href="${HOME}edit/#st-bio">Добавить описание</a>`}</section>`
      : "",
    projects: sectionHtml(person, "projects", ctx),
    certificates: sectionHtml(person, "certificates", ctx),
    skills: sectionHtml(person, "skills", ctx),
    contacts: contacts(person),
    github: login ? githubCard(login, student, ctx.token) : person.owner
      ? `<section class="pf-card"><h2>Активность на GitHub</h2><p class="pf-meta">Добавьте ссылку на GitHub, чтобы показать календарь вкладов.</p><a class="pf-link" data-open-editor href="${HOME}edit/#st-github">Добавить GitHub</a></section>`
      : "",
    sharing: person.owner ? sharingCard(person.share_token) : "",
  };
}

function profilePortrait(person, token) {
  const portrait = avatar(person, token, 208);
  if (!person.owner) return portrait;
  return `<div class="pf-portrait-tools">
    <a class="edge-avatar-trigger" href="${HOME}edit/#avatar" aria-label="Редактировать фото" title="Редактировать фото">${portrait}</a>
    <a class="pf-profile-edit" href="${HOME}edit/" aria-label="Редактировать профиль" title="Редактировать профиль">
      ${pencil}
    </a></div>`;
}

function sectionTitle(section) {
  return sectionFields[section]?.title || collections[section]?.title || "Доступ к профилю";
}

function sectionEditButton(section) {
  if (collections[section]?.kind) return "";
  const label = `Редактировать раздел «${sectionTitle(section)}»`;
  return `<button type="button" id="edit-section-${section}" class="pf-section-pencil pf-section-edit" data-edit-section="${section}"
    aria-expanded="false" title="${label}" aria-label="${label}">${pencil}</button>`;
}

function bindInlineSections(board, person, ctx, student) {
  const wrapper = key => board.querySelector(`[data-profile-section="${key}"]`);
  const readCard = key => wrapper(key).querySelector(":scope > section:not([data-inline-editor])");

  function bindSharing() {
    wireSharing(readCard("sharing"), person.share_token, token => {
      person.share_token = token;
      renderCards(["sharing"]);
    });
  }

  function renderCards(keys) {
    const markup = portfolioSections(person, ctx, student);
    for (const key of keys) {
      const previous = readCard(key);
      const editing = previous.hidden;
      previous.insertAdjacentHTML("afterend", markup[key]);
      const next = previous.nextElementSibling;
      next.hidden = editing;
      previous.remove();
      if (key === "sharing") bindSharing();
      if (key === "github" && person.github) {
        runCalendar(next);
      }
      if (key === "projects" || key === "certificates") mountMedia(next);
    }
  }

  const refreshCollections = bindCollectionEditors(board, person, "", renderCards);
  window.TalantResumeLaunch.bind(board.closest(".pf-profile").querySelector("[data-resume-open]"), {
    ownerKey: person.id || person.handle,
    getProfile: () => rpc("tn_resume_import_state"),
    async loadDictionary({signal}) {
      const {data, error} = await sb.rpc("tn_resume_skill_dictionary").abortSignal(signal);
      if (error) throw error;
      return data;
    },
    save: selection => rpc("tn_import_resume", {p_data: selection}),
    saveEntry: ({entry, expected, request_id}) => entry.kind === "about"
      ? rpc("tn_import_resume_bio", {p_bio: entry.bio, p_expected: expected})
      : rpc("tn_import_resume_entry", {p_entry: entry, p_request_id: request_id}),
    hasAboutDraft: () => Boolean(wrapper("about")?.querySelector("[data-inline-editor]")),
    hasDraft: () => ["skills", "contacts", "github"].some(key => wrapper(key)?.querySelector("[data-inline-editor]")),
    async refresh(result) {
      if (result.kind === "project" || result.kind === "certificate") {
        return refreshCollections([result.kind + "s", "skills"]);
      }
      if (result.kind === "about") {
        person.bio = result.bio;
        if (board.isConnected) renderCards(["about"]);
        return;
      }
      const fresh = await rpc("tn_student_profile", {p_section: ""});
      if (!board.isConnected || !fresh?.owner) return;
      const githubChanged = fresh.github !== person.github;
      for (const key of ["skills", "manual_skills", ...Object.keys(contactFields)]) person[key] = fresh[key];
      renderCards(githubChanged ? ["skills", "contacts", "github"] : ["skills", "contacts"]);
    },
  });

  board.addEventListener("click", event => {
    const target = event.target.closest("button[data-edit-section], [data-open-editor]");
    if (!target || event.defaultPrevented) return;
    const card = target.closest("[data-profile-section]");
    if (!card || card.querySelector("[data-inline-editor]")) return;
    const key = card.dataset.profileSection;
    const pencilButton = card.querySelector("[data-edit-section]");
    const read = readCard(key);
    if (read.querySelector('form[aria-busy="true"]')) return;
    event.preventDefault();
    const editor = document.createElement("section");
    editor.className = "pf-card pf-inline-editor";
    editor.dataset.inlineEditor = key;
    editor.setAttribute("aria-labelledby", "inline-title-" + key);
    editor.innerHTML = `<h2 id="inline-title-${key}">${sectionTitle(key)}</h2><div data-inline-body></div>`;
    const host = editor.querySelector("[data-inline-body]");
    read.hidden = true;
    pencilButton.hidden = true;
    pencilButton.setAttribute("aria-expanded", "true");
    card.append(editor);
    function close() {
      const returnFocus = editor.contains(document.activeElement) || document.activeElement === document.body;
      editor.remove();
      readCard(key).hidden = false;
      pencilButton.hidden = false;
      pencilButton.setAttribute("aria-expanded", "false");
      if (returnFocus) {
        pencilButton.focus({preventScroll: true});
        const box = pencilButton.getBoundingClientRect();
        if (box.bottom < 0 || box.top > innerHeight) pencilButton.scrollIntoView({block: "nearest"});
      }
    }
    openInlineFields({host, section: key, person, onCancel: close, onSave: async patch => {
      let affected = [key];
      if (key === "sharing") {
        if (patch.enabled !== Boolean(person.share_token)) {
          person.share_token = await rpc("tn_student_sharing", {p_enabled: patch.enabled});
        }
      } else if (Object.keys(patch).length) {
        const saved = await rpc("tn_update_profile_section", {p_section: key, p_data: patch});
        if (key === "skills") person.manual_skills = saved.skills;
        else {
          for (const name of Object.keys(patch)) person[name] = saved[name];
          if ("github" in patch) affected = ["github", "contacts"];
        }
      }
      if (!board.isConnected) return;
      if (key !== "skills") renderCards(affected);
      close();
      notify("Раздел «" + sectionTitle(key) + "» сохранён.");
      if (key === "skills") await refreshCollections(["skills"]);
    }});
  });
  bindSharing();
}

function bindCollectionEditors(root, person, fullSection, render) {
  const revisions = new Map();
  async function refresh(keys) {
    const requests = keys.map(key => {
      const version = (revisions.get(key) || 0) + 1;
      revisions.set(key, version);
      return [key, version];
    });
    try {
      const summary = await rpc("tn_student_profile", {p_section: fullSection});
      if (!root.isConnected || !summary?.owner) return;
      const fresh = requests.filter(([key, version]) => revisions.get(key) === version);
      for (const [key] of fresh) {
        person[key] = summary[key];
        if (key === "skills") person.manual_skills = summary.manual_skills;
      }
      render(fresh.map(([key]) => key));
      return true;
    } catch {
      if (!root.isConnected || !requests.some(([key, version]) => revisions.get(key) === version)) return;
      const id = "refresh-" + keys[0];
      notify("Изменения сохранены. Не удалось обновить список в профиле.", {
        id, type: "warning", action: {label: "Обновить список", onClick: () => {
          window.TalantNotifications.dismiss(id);
          void refresh(keys);
        }},
      });
    }
  }
  bindEntryDialogs(root, entryEditor, kind => refresh(fullSection ? [fullSection] : [kind + "s", "skills"]));
  return refresh;
}

const renderedProfiles = new WeakMap();
async function displayProfile({ student, token, section, base, query }, current, access) {
  const [person, role] = await Promise.all([
    rpc("tn_student_profile", { p_student: student, p_token: token, p_section: section }),
    access,
  ]);
  if (!current()) return;
  if (!student && !token && role !== "student") {
    return unavailable("Войдите в подтверждённый аккаунт студента, чтобы открыть свой профиль.");
  }
  if (!person && !student && !token) {
    return profileEditor(current, null);
  }
  if (!person) return unavailable(token ? "Владелец мог отключить доступ по этой ссылке." : "");
  const previous = document.querySelector("#main .pf-profile, #main .pf-collection-page");
  const signature = JSON.stringify(person);
  if (current.refresh && previous && renderedProfiles.get(previous) === signature) {
    previous.querySelector("[data-github-activity]")?.dispatchEvent(new Event("talant:refresh-calendar"));
    return;
  }
  const ctx = { base, token, full: Boolean(section), search: query };
  if (section) {
    showPage(`${collections[section].title} · ${person.full_name}`, `<section class="pf-wrap pf-collection-page">
      <a class="pf-back" href="${esc(base + query)}#${section}">К портфолио</a><p class="pf-meta">${esc(person.full_name)}</p>${sectionHtml(person, section, ctx)}</section>`);
    if (person.owner && collections[section].kind) {
      const root = document.querySelector(".pf-collection-page");
      bindCollectionEditors(root, person, section, () => {
        root.querySelector(".pf-card").outerHTML = sectionHtml(person, section, ctx);
        mountMedia(root);
      });
    }
  } else {
    const order = normalizeSectionOrder(person.section_order);
    const cards = portfolioSections(person, ctx, student);
    showPage(person.full_name, `<div class="pf-wrap pf-profile">
      ${student ? `<a class="pf-back" href="${esc(CATALOG + query)}#student-${esc(student)}">К каталогу студентов</a>` : ""}
      <div class="pf-profile-layout"><header class="pf-identity">${profilePortrait(person, token)}<div class="pf-identity-text">
        <h1>${esc(person.full_name)}</h1><p class="portfolio-handle">@${esc(person.handle)}</p></div>
        <div class="pf-academics">${person.specialty ? `<p class="pf-specialty">${esc(person.specialty)}</p>` : ""}
        <ul class="pf-facts" aria-label="Образование и статус"><li>${esc(person.faculty)}</li><li>${person.course} курс</li><li>${esc(statuses[person.search_status])}</li></ul>
        ${person.open_projects ? `<p class="pf-meta">Открыт к проектам и соревнованиям университета</p>` : ""}</div>
        ${person.owner ? '<button class="tn-btn tn-btn--secondary pf-resume-action" type="button" data-resume-open>Заполнить из резюме</button>' : ""}</header>
      <div class="pf-section-column"><div class="pf-sections" data-profile-sections>${order.filter(key => cards[key]).map(key =>
        `<div data-profile-section="${key}">${person.owner ? sectionEditButton(key) : ""}${cards[key]}</div>`).join("")}</div></div></div></div>`);
    if (person.owner) {
      bindInlineSections(document.querySelector("[data-profile-sections]"), person, ctx, student);
      bindProfileLayout({
        notify,
        container: document.querySelector("[data-profile-sections]"),
        save: order => rpc("tn_save_section_order", { p_order: order }),
      });
      if (!current.refresh && location.hash.startsWith("#edit-section-")) document.getElementById(location.hash.slice(1))?.focus();
    }
    if (person.github) runCalendar();
  }
  renderedProfiles.set(document.querySelector("#main .pf-profile, #main .pf-collection-page"), signature);
  mountMedia();
}

function field(name, title, control, hint = "") {
  return `<div class="form-field" data-field="${name}"><label for="st-${name}">${title}</label>${control}
    ${hint ? `<small class="field-help">${hint}</small>` : ""}<p class="form-errors" id="error-${name}" data-error-for="${name}" role="alert" hidden></p></div>`;
}
function input(name, title, value = "", attrs = "") {
  return field(name, title, `<input id="st-${name}" name="${name}" value="${esc(value)}" ${attrs}>`);
}
function area(name, title, value, limit, rows = 3) {
  return field(name, title, `<textarea id="st-${name}" name="${name}" maxlength="${limit}" rows="${rows}">${esc(value)}</textarea>`);
}
function segments(name, title, values, selected, compact = false) {
  return `<div class="form-field" data-field="${name}"><fieldset class="editor-course"><legend>${title}</legend><div class="editor-segments${compact ? "" : " editor-segments-text"}">${
    Object.entries(values).map(([key,label]) => `<label><input type="radio" name="${name}" value="${esc(key)}" ${key === String(selected) ? "checked" : ""} required><span>${esc(label)}</span></label>`).join("")
    }</div></fieldset><p class="form-errors" data-error-for="${name}" role="alert" hidden></p></div>`;
}
function formSection(title, fields) {
  return `<section class="form-section"><h2>${title}</h2><div class="form-section-fields">${fields}</div></section>`;
}
function editorShell(title, back, sections, {canDelete = false, newProfile = false} = {}) {
  const heading = newProfile ? `<header class="tn-mascot-state tn-mascot-state--compact student-welcome">
    <div class="tn-mascot-copy"><h1>${title}</h1><p>Укажите ФИО, факультет и курс. Навыки и проекты можно добавить позже.</p></div>
    ${mascotImage("welcome")}</header>` : `<h1>${title}</h1>`;
  return `<section class="student-editor"><a class="editor-back" href="${esc(back)}">Назад</a>${heading}
    <form id="student-editor" novalidate><p role="alert" data-form-errors></p>${sections}
      <div class="editor-footer"><span data-edit-state role="status" aria-live="polite"></span><div class="editor-commands">
      <button class="editor-command" type="button" data-cancel hidden>Отменить</button><button class="editor-command primary-edit" type="submit">Сохранить</button></div></div>
      ${canDelete ? `<div class="edge-delete"><button class="pf-link" type="button" data-delete>Удалить запись</button></div>` : ""}</form></section>`;
}
function setError(form, name, message) {
  const err = form.querySelector(`[data-error-for="${name}"]`);
  if (!err) { fieldError(form, new Error(message)); return; }
  err.textContent = message; err.hidden = false;
  const control = form.elements.namedItem(name);
  const input = control?.focus ? control : control?.[0];
  input?.setAttribute("aria-invalid", "true");
  if (err.id) input?.setAttribute("aria-describedby", err.id);
  input?.focus();
}
function verifyForm(form) {
  form.querySelectorAll("[data-error-for]").forEach(el => { el.hidden = true; el.textContent = ""; });
  form.querySelectorAll("[aria-invalid]").forEach(el => el.removeAttribute("aria-invalid"));
  const invalid = [...form.elements].find(el => el.willValidate && (!el.validity.valid || (el.required && ["text","textarea"].includes(el.type) && !el.value.trim())));
  if (!invalid) return true;
  const message = invalid.validity.typeMismatch && invalid.type === "email" ? "Введите электронную почту в формате name@example.com."
    : invalid.validity.typeMismatch ? "Введите полный адрес со ссылкой на страницу." : invalid.validity.patternMismatch
    ? "Проверьте формат значения." : invalid.validity.tooLong ? "Сократите значение до указанной длины." : "Заполните это поле.";
  setError(form, invalid.name, message);
  return false;
}
function attachEditor(form, reset) {
  const state = form.querySelector("[data-edit-state]");
  const cancel = form.querySelector("[data-cancel]");
  const dirty = () => { state.textContent = "Есть несохранённые изменения"; cancel.hidden = false; };
  form.addEventListener("input", event => {
    dirty();
    const control = event.target;
    if (!control.name || control.type === "file") return;
    const error = control.closest("[data-field]")?.querySelector("[data-error-for]");
    if (error && !error.hidden) {
      error.hidden = true; error.textContent = "";
      control.removeAttribute("aria-invalid"); control.removeAttribute("aria-describedby");
    }
  });
  form.addEventListener("change", dirty);
  cancel.addEventListener("click", async () => { await reset(); notify("Изменения отменены.", { type: "info" }); });
  // The shared skills control uses buttons both for choosing and removing a value.
  form.querySelector("[data-skills]")?.addEventListener("click", e => { if (e.target.closest("button,[role=option]")) dirty(); });
}

function fileControls(kind, currentId, person = {}) {
  const error = '<p id="error-upload" data-error-for="upload" class="form-errors" role="alert" hidden></p>';
  if (kind === "avatar") {
    const action = currentId ? "Редактировать фото" : "Выбрать фото";
    return `<div class="form-field edge-file edge-avatar-editor" data-field="upload">
      <button type="button" class="edge-avatar-trigger" data-file-preview aria-label="Редактировать аватар">${avatar(person)}</button>
      <button type="button" class="edge-file-button" data-edit-avatar aria-describedby="upload-hint">${action}</button>
      <input type="file" hidden name="upload" accept="${AVATAR_ACCEPT}">
      <small id="upload-hint">JPEG, PNG, WebP до 10 МБ.</small>${error}</div>`;
  }
  return `<div class="form-field edge-file" data-field="upload">
    <div data-file-preview>${currentId ? media(person, "") : ""}</div>
    <div class="edge-file-control"><input class="edge-native-file" type="file" name="upload" id="st-upload" accept="image/jpeg,image/png,image/webp,application/pdf" aria-describedby="upload-hint">
      <label for="st-upload" class="edge-file-button">Выбрать файл</label></div>
    <small data-selected-file hidden></small><small id="upload-hint">JPEG, PNG, WebP или PDF, до 10 МБ.</small>
    <button class="pf-link" data-remove-file type="button" ${currentId ? "" : "hidden"}>Удалить файл</button>${error}</div>`;
}

function attachAvatar(form, person) {
  const input = form.elements.upload;
  const preview = form.querySelector("[data-file-preview]");
  const edit = form.querySelector("[data-edit-avatar]");
  const error = form.querySelector("[data-error-for=upload]");
  // Legacy profiles have the full uploaded photo in avatar_id until their first recrop.
  const savedSourceId = person.avatar_original_id || person.avatar_id;
  let source = savedSourceId ? fileUrl(savedSourceId) : null;
  let crop = person.avatar_crop || null;
  let frame = person.avatar_frame || "none";
  let rendition = null;
  let previewUrl = "";
  let editing = false;
  const uploaded = new WeakMap();

  function update() {
    const action = source ? "Редактировать фото" : "Выбрать фото";
    edit.textContent = action;
    preview.innerHTML = avatar({
      full_name: form.elements.full_name.value,
      avatar_id: source && person.avatar_id,
      avatar_frame: frame,
    }, "", 96, previewUrl);
  }
  function reportError(message) {
    error.textContent = message;
    error.hidden = false;
    edit.setAttribute("aria-describedby", "upload-hint error-upload");
    edit.focus();
  }
  function clearError() {
    error.hidden = true;
    error.textContent = "";
    edit.setAttribute("aria-describedby", "upload-hint");
  }
  async function open(opener, selected) {
    if (editing || form.getAttribute("aria-busy") === "true") return;
    editing = true;
    try {
      const result = await editAvatar({
        source: selected || source, crop: selected ? null : crop, frame,
        generate: Boolean(selected), initials: initialsFor(form.elements.full_name.value), opener,
      });
      if (!result || !form.isConnected) return;
      if (result.removed || result.file) {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        rendition = result.file || null;
        previewUrl = rendition ? URL.createObjectURL(rendition) : "";
      }
      source = result.removed ? null : result.source;
      frame = result.frame;
      if (frame !== "none") form.elements.search_status.value = frame === "working" ? "none" : frame;
      crop = source && (rendition || person.avatar_original_id) ? result.crop : null;
      clearError();
      update();
      edit.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (err) {
      reportError(err.message || "Не удалось открыть фото. Попробуйте ещё раз.");
    } finally {
      editing = false;
    }
  }
  edit.addEventListener("click", () => source ? open(edit) : input.click());
  preview.addEventListener("click", () => open(preview));
  form.addEventListener("change", event => {
    if (event.target.name !== "search_status" || frame === "none") return;
    frame = event.target.value === "none" ? "working" : event.target.value;
    update();
  });
  input.addEventListener("input", event => event.stopPropagation());
  input.addEventListener("change", event => {
    event.stopPropagation();
    const selected = input.files[0];
    input.value = "";
    if (!selected) return;
    const issue = validateAvatarFile(selected);
    if (issue) return reportError(issue);
    clearError();
    open(document.activeElement === preview ? preview : edit, selected);
  });
  form.elements.full_name.addEventListener("input", () => { if (!source) update(); });
  const dispose = onViewRemoved(form, () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  });
  async function uploadOnce(file, kind) {
    if (!uploaded.has(file)) uploaded.set(file, await uploadFile(file, kind));
    return uploaded.get(file);
  }
  return {
    dispose,
    async save() {
      try {
        let originalId = null;
        let avatarId = null;
        if (source) {
          originalId = rendition ? savedSourceId : person.avatar_original_id;
          if (source instanceof Blob) originalId = await uploadOnce(source, "avatar_original");
          avatarId = rendition ? await uploadOnce(rendition, "avatar") : person.avatar_id;
        }
        return { avatar_original_id: originalId || null, avatar_id: avatarId, avatar_crop: crop, avatar_frame: frame };
      } catch (err) {
        reportError(/[А-Яа-яЁё]/.test(err.message) ? err.message : "Не удалось загрузить фото. Проверьте подключение и нажмите «Сохранить» ещё раз.");
        return null;
      }
    },
  };
}

function attachFile(form, kind, originalId, person) {
  if (kind === "avatar") return attachAvatar(form, person);
  const fileInput = form.elements.upload;
  const remove = form.querySelector("[data-remove-file]");
  const preview = form.querySelector("[data-file-preview]");
  const accept = new Set(fileInput.accept.split(","));
  let storedId = originalId, chosen = null, objectUrl = "", fileError = "";
  function update() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = chosen ? URL.createObjectURL(chosen) : "";
    if (chosen) {
      preview.innerHTML = chosen.type === "application/pdf"
        ? `<a class="edge-local-file" rel="noopener" href="${esc(objectUrl)}" target="_blank">Посмотреть выбранный PDF</a>`
        : `<img class="edge-local-img" src="${esc(objectUrl)}" alt="Предпросмотр выбранного файла">`;
    } else {
      preview.innerHTML = storedId ? media(person, "") : "";
      mountMedia(preview);
    }
    const name = form.querySelector("[data-selected-file]");
    name.textContent = chosen?.name || (storedId && person.file_name) || "";
    name.hidden = !name.textContent;
    remove.hidden = !chosen && !storedId;
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (!file) return;
    const err = file.size > 10 * 1024 * 1024 ? "Размер файла должен быть не больше 10 МБ." : !accept.has(file.type) ? "Выберите файл одного из разрешённых форматов." : "";
    fileError = err;
    if (err) { setError(form, "upload", err); fileInput.value = ""; remove.hidden = false; return; }
    form.querySelector("[data-error-for=upload]").hidden = true;
    chosen = file; update();
  });
  remove.addEventListener("click", () => {
    fileInput.value = ""; chosen = null; storedId = null; fileError = ""; update();
    form.querySelector("[data-error-for=upload]").hidden = true;
    fileInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  update();
  const dispose = onViewRemoved(form, () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  });
  let uploadedFile, uploadedId;
  return {
    present: () => Boolean(chosen || storedId),
    valid() { if (fileError) setError(form, "upload", fileError); return !fileError; },
    async save() {
      if (!chosen) return storedId || null;
      if (uploadedFile !== chosen) {
        try { uploadedId = await uploadFile(chosen, kind); }
        catch (error) {
          const message = /[А-Яа-яЁё]/.test(error.message) ? error.message : "Не удалось загрузить файл. Проверьте подключение и попробуйте снова.";
          setError(form, "upload", message);
          return undefined;
        }
        uploadedFile = chosen;
      }
      return uploadedId;
    },
    dispose,
  };
}


async function profileEditor(current, loadedProfile) {
  const [profile, refs] = await Promise.all([
    loadedProfile === undefined ? rpc("tn_student_profile") : loadedProfile, referenceData(),
  ]);
  const handle = profile?.handle ?? await rpc("tn_my_handle");
  if (!current()) return;
  const person = profile || { handle, search_status: "none", avatar_frame: "none", faculty:"ШЦТ", manual_skills: [] };
  const title = profile ? "Редактировать профиль" : "Создать профиль";
  const section = Object.keys(sectionFields).find(key => location.hash === "#" + sectionFields[key].field);
  const returnTo = section ? HOME + "#edit-section-" + section : HOME;
  const publicContacts = Object.entries(contactFields).map(([name, {label}]) =>
    input(name, label, person[name], contactAttributes(name))).join("");
  showPage(title, editorShell(title, profile ? returnTo : "/jobs/",
    formSection("Личные данные", fileControls("avatar", person.avatar_id, person) +
      input("full_name","ФИО *",person.full_name,'type="text" maxlength="160" autocomplete="name" required') +
      input("handle","Никнейм *",person.handle,'type="text" maxlength="25" autocomplete="off" autocapitalize="none" spellcheck="false" required')) +
    formSection("Учёба",field("faculty","Факультет *",'<select id="st-faculty" name="faculty" required><option>ШЦТ</option></select>') +
      field("specialty","Специальность",`<select id="st-specialty" name="specialty"><option value="">Не указана</option>${options(Object.fromEntries(refs.specialties.map(x=>[x,x])), person.specialty)}</select>`) +
      segments("course","Курс *",Object.fromEntries(refs.courses.map(x=>[x,x])),person.course,true)) +
    formSection("О себе",area("bio","Короткое био",person.bio,300) + `<span data-bio-count class="editor-counter">${(person.bio || "").length} / 300</span>`) +
    formSection("Навыки и интересы",'<div id="manual-skills" data-skills></div>' + segments("search_status","Статус поиска",statuses,person.search_status) +
      `<label class="edge-check"><input type="checkbox" name="open_projects" ${person.open_projects ? "checked" : ""}>Открыт к университетским проектам и соревнованиям</label>`) +
    formSection("Публичные контакты", `<small class="field-help">${contactHint}</small>` + publicContacts), {newProfile: !profile}));
  const form = document.querySelector("#student-editor");
  function profileFields() {
    const data = Object.fromEntries(new FormData(form));
    delete data.upload;
    data.open_projects = form.elements.open_projects.checked;
    data.handle = data.handle.trim().replace(/^@/, "").toLowerCase();
    return data;
  }
  const initialFields = profileFields();
  const initialSkills = new Set(person.manual_skills);
  const file = attachFile(form, "avatar", person.avatar_id, person);
  attachEditor(form, () => profileEditor(() => form.isConnected));
  form.elements.bio.addEventListener("input", () => { form.querySelector("[data-bio-count]").textContent = `${form.elements.bio.value.length} / 300`; });
  // Avatar and status respond immediately while the saved skill labels load.
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true;
  form.onsubmit = event => event.preventDefault();
  const pickerReady = skillPicker(form.querySelector("[data-skills]"),person.manual_skills);
  function followEditorAnchor() {
    if (!form.isConnected) return;
    if (location.hash === "#avatar") {
      history.replaceState(history.state, "", location.pathname + location.search);
      form.querySelector("[data-file-preview]").click();
      return;
    }
    const anchor = Object.values(sectionFields).find(item => location.hash === "#" + item.field);
    if (anchor) {
      const target = anchor.field === sectionFields.skills.field ? form.querySelector("[data-skills] input") : form.querySelector("#" + anchor.field);
      target?.focus();
    }
  }
  const main = form.closest("main");
  main.addEventListener("talant:workspace-restored", followEditorAnchor);
  onViewRemoved(form, () => main.removeEventListener("talant:workspace-restored", followEditorAnchor));
  if (!current.refresh) followEditorAnchor();
  const picker = await pickerReady;
  if (!isRetained(form)) return;
  submit.disabled = false;
  form.addEventListener("submit", e => {
    e.preventDefault();
    if (!verifyForm(form)) return;
    const data = profileFields();
    if (!/^[a-z0-9_]{3,24}$/.test(data.handle)) return setError(form,"handle","Используйте от 3 до 24 латинских букв, цифр или знаков подчёркивания.");
    // Keep changes made in other tabs since this editor opened, including CV imports.
    if (profile) {
      for (const key of Object.keys(data)) {
        if (data[key] === initialFields[key]) delete data[key];
      }
    }
    const invalidContact = normalizeContacts(data);
    if (invalidContact) return setError(form, invalidContact.name, invalidContact.message);
    const skills = picker.value();
    const keepSkills = profile && skills.length === initialSkills.size && skills.every(id => initialSkills.has(id));
    busy(form, async () => {
      const photo = await file.save();
      if (!photo) return;
      if (!profile || photo.avatar_frame !== (person.avatar_frame ?? "none")) data.avatar_frame = photo.avatar_frame;
      if (!profile || photo.avatar_id !== (person.avatar_id ?? null) || photo.avatar_original_id !== (person.avatar_original_id ?? null) ||
          ["x","y","zoom","rotation"].some(key => photo.avatar_crop?.[key] !== person.avatar_crop?.[key])) {
        data.avatar_id = photo.avatar_id;
        data.avatar_original_id = photo.avatar_original_id;
        data.avatar_crop = photo.avatar_crop;
      }
      try { await rpc("tn_save_student",{ p_data:data, p_skills:keepSkills ? null : skills }); }
      catch (err) {
        if (Object.hasOwn(contactFields, err.details)) return setError(form, err.details, humanError(err));
        if (err.message?.includes("никнейм")) return setError(form, "handle", err.message);
        throw err;
      }
      if (!form.isConnected) return;
      file.dispose();
      navigate(returnTo, "Профиль сохранён.");
    });
  });
}

async function entryEditor(kind, id, current, dialog) {
  const editing = Boolean(id);
  const entryId = id || crypto.randomUUID();
  const section = kind === "project" ? "projects" : "certificates";
  const returnSection = new URLSearchParams(location.search).get("return") === section;
  const back = returnSection ? `${HOME}collections/${section}/` : HOME;
  const entry = editing ? await rpc("tn_my_entry", {p_id:id}) : {kind, status:"active", skills:[]};
  if (!current()) return;
  if (!entry || entry.kind !== kind) {
    if (dialog) throw new Error("Запись недоступна. Возможно, она была удалена.");
    return unavailable("Запись недоступна.");
  }
  const noun = kind === "project" ? "проект" : "сертификат";
  const title = `${editing ? "Редактировать" : "Добавить"} ${noun}`;
  const details = input("title","Название *",entry.title,'type="text" maxlength="200" required') +
    (kind === "project" ? area("description","Описание проекта и личного вклада",entry.description,3000,4) +
      segments("status","Статус проекта",{active:"В работе",done:"Завершён"},entry.status) +
      monthDateField("started_on","Дата начала",entry.started_on) + monthDateField("ended_on","Дата окончания",entry.ended_on) :
      input("issuer","Организация, выдавшая сертификат *",entry.issuer,'type="text" maxlength="200" required') +
      monthDateField("issued_on","Дата выдачи",entry.issued_on) + monthDateField("expires_on","Дата истечения срока действия",entry.expires_on));
  const material = fileControls("portfolio",entry.file_id,entry) +
    input("external_url","Внешняя ссылка",entry.external_url,'type="url" maxlength="1000" placeholder="https://…"') +
    "<small>Добавьте один файл или одну внешнюю ссылку.</small>";
  const groups = [[kind === "project" ? "О проекте" : "О сертификате", details], ["Навыки",'<div data-skills></div>'], ["Материал", material]];
  let form;
  if (dialog) {
    const sections = groups.map(([heading, fields], index) =>
      `<div class="form-section">${index ? `<h3>${heading}</h3>` : ""}<div class="form-section-fields">${fields}</div></div>`).join("");
    form = dialogEntryForm(dialog.host, title, sections, editing);
    form.querySelector("[data-cancel]").onclick = dialog.onCancel;
    form.elements.title.focus({preventScroll: true});
  } else {
    showPage(title, editorShell(title,back,groups.map(([heading, fields]) => formSection(heading, fields)).join(""), {canDelete: editing}));
    form = document.querySelector("#student-editor");
  }
  // Prevent native navigation while previously selected skills are being read.
  form.onsubmit = event => event.preventDefault();
  bindMonthDates(form);
  const submit = form.querySelector("button[type=submit]");
  submit.disabled = true;
  const picker = await skillPicker(form.querySelector("[data-skills]"),entry.skills);
  if (!isRetained(form)) return;
  const initialSkills = new Set(picker.value());
  submit.disabled = false;
  const file = attachFile(form,"portfolio",entry.file_id,entry);
  if (!dialog) attachEditor(form, () => entryEditor(kind, id, () => form.isConnected));

  function finish(message) {
    if (!form.isConnected) return;
    file.dispose();
    if (dialog) return dialog.onSaved(message);
    navigate(back, message);
  }
  async function write(action, label) {
    await busy(form, async () => {
      const controls = dialog ? [...form.querySelectorAll(".inline-entry-fields, [data-cancel], [data-delete]")] : [];
      for (const control of controls) control.disabled = true;
      submit.textContent = label;
      try { await action(); }
      finally {
        for (const control of controls) control.disabled = false;
        submit.textContent = "Сохранить";
      }
    });
    if (dialog && current()) {
      const error = form.querySelector("[data-form-feedback]");
      const invalid = form.querySelector('[aria-invalid="true"]');
      if (error?.textContent) error.focus();
      else invalid?.focus();
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!verifyForm(form) || !file.valid()) return;
    const data = Object.fromEntries(new FormData(form));
    const dates = readMonthDates(form);
    if (Object.keys(dates.errors).length) {
      const controls = Object.entries(dates.errors).map(([name, message]) => monthDateError(form, name, message));
      controls[0]?.focus();
      return;
    }
    for (const key of Object.keys(dates.values)) {
      delete data[key + "_month"];
      delete data[key + "_year"];
    }
    delete data.upload;
    data.external_url = data.external_url.trim();
    if (data.external_url && file.present()) return setError(form,"external_url","Удалите файл или очистите ссылку. Можно прикрепить один материал.");
    if (data.external_url) {
      let link;
      try { link = new URL(data.external_url); } catch { /* handled below */ }
      if (!link || !["https:","http:"].includes(link.protocol) || link.username || link.password) return setError(form,"external_url","Введите ссылку, которая начинается с https:// или http://.");
      if (data.external_url !== entry.external_url) data.external_url = link.href;
    }
    write(async () => {
      data.file_id = await file.save();
      if (data.file_id === undefined) return;
      let skillIds = picker.value();
      if (editing) {
        for (const [key, value] of Object.entries(data)) {
          if ((value ?? "") === (entry[key] ?? "")) delete data[key];
        }
        data.edit_existing = true;
        if (skillIds.length === initialSkills.size && skillIds.every(skill => initialSkills.has(skill))) skillIds = null;
      }
      try {
        await rpc("tn_save_entry",{p_id:entryId,p_kind:kind,p_data:data,p_skills:skillIds});
      } catch (err) {
        if (!Object.hasOwn(dates.values, err.details)) throw err;
        monthDateError(form, err.details, err.message)?.focus();
        return;
      }
      await finish(kind === "project" ? "Проект сохранён." : "Сертификат сохранён.");
    }, "Сохраняем…");
  };
  form.querySelector("[data-delete]")?.addEventListener("click",() => {
    if (!confirm(`Удалить ${noun} «${entry.title}»?`)) return;
    write(async () => {
      await rpc("tn_delete_entry",{p_id:id});
      await finish("Запись удалена.");
    }, "Удаляем…");
  });
}


function filtersFrom(search) {
  const params = new URLSearchParams(search);
  return Object.fromEntries(["name","skill","course","status","specialty","projects","page"].map(key=>[key,params.get(key) || ""]));
}
function queryFor(values) {
  const p = new URLSearchParams();
  for (const [key,val] of Object.entries(values)) if (val && !(key==="page" && String(val)==="1")) p.set(key,val);
  return p.size ? `?${p}` : "";
}
function catalogControls(values, refs) {
  const radios = (name,title,valuesByKey,selected) => `<fieldset><legend>${title}</legend><div class="catalog-choices">${Object.entries(valuesByKey).map(([value,label])=>
    `<label><input type="radio" name="${name}" value="${esc(value)}" ${value===selected ? "checked" : ""}><span>${esc(label)}</span></label>`).join("")}</div></fieldset>`;
  return `<form role="search" aria-label="Поиск студентов" id="catalog-search"><div class="toolbar">
    <label class="catalog-query"><span>Имя студента или никнейм</span><input id="catalog-name" type="search" name="name" placeholder="Фамилия или @никнейм" autocomplete="off" maxlength="160" value="${esc(values.name)}"></label>
    <label class="catalog-query"><span>Навык</span><input id="catalog-skill" type="search" name="skill" placeholder="Например, Python" maxlength="255" value="${esc(values.skill)}"></label>
    <button type="button" class="catalog-filter-button" aria-controls="catalog-filters" aria-expanded="false"><span class="catalog-filter-icon" aria-hidden="true"></span>Фильтры<span class="catalog-badge" data-badge></span></button>
    <button type="submit" class="catalog-submit">Найти</button></div>
    <div class="catalog-panel" id="catalog-filters" hidden>${radios("course","Курс",{"":"Все курсы",...Object.fromEntries(refs.courses.map(x=>[x,`${x} курс`]))},values.course)}
      ${radios("status","Статус поиска",{"":"Все статусы",...statuses},values.status)}
      <label class="catalog-specialty">Специальность<select name="specialty"><option value="">Все специальности</option>${options(Object.fromEntries(refs.specialties.map(x=>[x,x])),values.specialty)}</select></label>
      <label class="catalog-projects"><input type="checkbox" name="projects" value="1" ${values.projects==="1" ? "checked" : ""}>Открыты к проектам университета</label></div></form>`;
}
const filterLabels = {
  name:v=>v, skill:v=>v, course:v=>`${v} курс`,status:v=>statuses[v],specialty:v=>v,projects:()=>"Открыты к проектам",
};
function resultsHtml(result, values) {
  const chips = Object.entries(values).filter(([key,v])=>v && Object.hasOwn(filterLabels,key)).map(([key,value])=> {
    const label = filterLabels[key](value) || value;
    return `<a class="catalog-chip" data-filter-url href="${esc(CATALOG+queryFor({...values,[key]:"",page:""}))}" aria-label="Снять условие «${esc(label)}»">${esc(label)} <span aria-hidden="true">×</span></a>`;
  });
  const active = chips.length ? `<div class="catalog-active" aria-label="Применённые условия">${chips.join("")}<a class="catalog-reset" data-filter-url href="${CATALOG}">Сбросить всё</a></div>` : "";
  const total = Number(result.total);
  const pages = Math.ceil(total/20), currentPage = Number(values.page)||1;
  const pagesHtml = pages>1 || currentPage>1 ? `<nav class="catalog-pages" aria-label="Страницы каталога">${currentPage>1 ? `<a data-filter-url href="${esc(CATALOG+queryFor({...values,page:currentPage-1}))}">Назад</a>` : ""}
      <span>Страница ${currentPage}${pages>=currentPage ? ` из ${pages}` : ""}</span>${pages>currentPage ? `<a data-filter-url href="${esc(CATALOG+queryFor({...values,page:currentPage+1}))}">Далее</a>` : ""}</nav>` : "";
  const rows = result.items.map(s => `<li class="row" id="student-${esc(s.id)}">${avatar(s,"",48)}
      <a class="student-person" href="${esc(CATALOG+s.id+"/"+queryFor(values))}"><strong class="student-name">${esc(s.full_name)}</strong>
        <span class="student-meta">@${esc(s.handle)}</span><span class="student-meta">${s.course} курс · ${esc(s.faculty)}${s.specialty ? ` · ${esc(s.specialty)}` : ""}</span></a>
      <span class="student-skills">${s.skills.map(esc).join(" · ")}</span>
      <div class="student-availability"><span class="student-status${s.search_status==="none" ? " inactive" : ""}">${esc(statuses[s.search_status])}</span>
        ${s.open_projects ? "<small>Открыт к проектам</small>" : ""}</div></li>`).join("");
  const header = `${active}<header class="catalog-results-header"><h2>Результаты поиска</h2><span role="status">${total} ${({one:"студент",few:"студента",many:"студентов"}[new Intl.PluralRules("ru-RU").select(total)] || "студентов")}</span></header>`;
  if (rows) return `${header}<ul class="rows">${rows}</ul>${pagesHtml}`;
  if (total > 0) {
    const firstPage = CATALOG + queryFor({...values, page:""});
    return `${header}<section class="catalog-empty"><h3>На этой странице нет студентов</h3><a class="catalog-reset" data-filter-url href="${esc(firstPage)}">На первую страницу</a></section>${pagesHtml}`;
  }
  return `${header}<section class="catalog-empty tn-mascot-state">
      <div class="tn-mascot-copy">
        <h3>${chips.length ? "Студенты не найдены" : "Каталог пока пуст"}</h3>
        <p>${chips.length ? "Попробуйте другой запрос или снимите фильтры." : "Здесь появятся студенты, которые заполнили профиль."}</p>
        ${chips.length ? `<a class="catalog-reset" data-filter-url href="${CATALOG}">Сбросить поиск</a>` : ""}
      </div>
      ${mascotImage(chips.length ? "search" : "welcome")}
    </section>`;
}
const refreshCatalog = new WeakMap();

async function showCatalog(current, access) {
  const initial = filtersFrom(location.search);
  const owns = current.owns || current;
  const role = await access;
  if (!owns()) return;
  if (!["university","company"].includes(role)) return unavailable("Каталог доступен сотрудникам университета и одобренным компаниям.");
  const restored = current.refresh && refreshCatalog.get(document.querySelector("#catalog-search"));
  if (restored) return restored(owns);
  const refs = await referenceData();
  function read(values) {
    return rpc("tn_student_catalog", {
      p_query: values.name || "", p_skill: values.skill || "",
      p_course: refs.courses.includes(Number(values.course)) ? Number(values.course) : null,
      p_status: values.status || "", p_specialty: values.specialty || "",
      p_projects: values.projects === "1", p_page: Math.max(1, parseInt(values.page, 10) || 1),
    });
  }
  if (!owns()) return;
  showPage("Студенты",`<section id="catalog"><h1 class="section-title">Студенты</h1>${catalogControls(initial,refs)}<div data-results aria-live="polite" aria-busy="true">Загрузка студентов…</div></section>`);
  const form = document.querySelector("#catalog-search"), output=document.querySelector("[data-results]");
  window.TalantCatalogFilters.mount(form);
  let pending = 0, openedRow = "";
  const main = form.closest("main");
  function onRestore() {
    const returnRow = location.hash.slice(1) || openedRow;
    openedRow = "";
    // Reserve this read synchronously, before role verification. A search started
    // after restoration must win even if verification is still pending.
    const revision = ++pending;
    const values = filtersFrom(location.search);
    refreshCatalog.set(form, owns => {
      if (revision === pending && owns()) return update(values, false, false, owns, returnRow);
    });
  }
  main.addEventListener("talant:workspace-restored", onRestore);
  onViewRemoved(form, () => main.removeEventListener("talant:workspace-restored", onRestore));
  async function update(values, historyMode, restoreFocus, owns = () => true, returnRow = "") {
    const request = ++pending;
    const isCurrent = () => request === pending && form.isConnected && owns();
    form.querySelector("[data-form-feedback]")?.replaceChildren();
    output.setAttribute("aria-busy","true");
    form.querySelector("[type=submit]").textContent = "Ищем…";
    try {
      const result = await read(values);
      if (!isCurrent()) return;
      if (historyMode) {
        history.pushState(null, "", CATALOG + queryFor(values));
        window.TalantWorkspace?.urlChanged();
      }
      output.innerHTML=resultsHtml(result,values);
      // The authorized query recreates the rows after a return from a portfolio.
      if (returnRow && document.activeElement === main) {
        const row = document.getElementById(returnRow);
        if (row && output.contains(row)) row.querySelector(".student-person")?.focus();
      }
      form.querySelector("[data-badge]").textContent = String(["course","status","specialty","projects"].filter(k=>values[k]).length || "");
      if (restoreFocus) form.elements.name.focus({preventScroll:true});
    } catch (error) {
      if (!isCurrent()) return;
      output.replaceChildren();
      fieldError(form,error);
      output.textContent="Не удалось загрузить список.";
    } finally {
      if (isCurrent()) { output.setAttribute("aria-busy","false");form.querySelector("[type=submit]").textContent="Найти"; }
    }
  }
  function setControls(values) {
    for (const key of Object.keys(filterLabels)) {
      const control = form.elements.namedItem(key);
      if (control.type==="checkbox") control.checked=values[key]==="1";
      else control.value=values[key] || "";
    }
  }
  form.addEventListener("submit",e=>{ e.preventDefault(); const values=Object.fromEntries(new FormData(form));update(values,true,false); });
  output.addEventListener("click",e=>{
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const person = e.target.closest(".student-person");
    if (person) openedRow = person.closest(".row").id;
    const link=e.target.closest("[data-filter-url]");
    if (!link) return;
    e.preventDefault();
    const values=filtersFrom(new URL(link.href).search);
    setControls(values);update(values,true,true);
  });
  if (!window.TalantWorkspace) {
    const restore = () => {
      if (!form.isConnected || !pathIs(CATALOG)) return;
      const values = filtersFrom(location.search);
      setControls(values);
      update(values, false, false);
    };
    addEventListener("popstate", restore);
    onViewRemoved(form, () => removeEventListener("popstate", restore));
  }
  await update(initial,false,false);
  if (!form.isConnected || !current() || current.refresh) return;
  const row = document.getElementById(location.hash.slice(1))?.querySelector(".student-person");
  row?.focus();
}

async function renderStudents(path, access, routeCurrent = () => true) {
  const sequence=++navigationSequence;
  const pathname=path.split(/[?#]/)[0].replace(/\/+$/,"") || "/";
  const current=()=>routeCurrent() && navigationSequence===sequence && pathIs(pathname);
  current.refresh = routeCurrent.refresh;
  current.owns = routeCurrent.owns || current;
  if (!current.owns()) return;
  const parts=pathname.split("/").filter(Boolean);
  if (parts[0]==="p") {
    const token=parts[1] || "", section=parts[3] || "";
    if (!sharePattern.test(token) || !(parts.length===2 || (parts.length===4 && parts[2]==="collections" && Object.hasOwn(collections,section)))) return unavailable();
    return displayProfile({student:null, token, section, base:`/p/${token}/`,query:""},current,access);
  }
  if (parts[0]!=="students") return unavailable();
  if (parts[1]==="catalog" || parts.length===1) {
    if (parts.length<=2) return showCatalog(current, access);
    if (!uuid.test(parts[2]) || !(parts.length===3 || (parts.length===5 && parts[3]==="collections" && Object.hasOwn(collections,parts[4])))) return unavailable();
    return displayProfile({student:parts[2], token:"", section:parts[4] || "", base:`${CATALOG}${parts[2]}/`,query:location.search},current,access);
  }
  if (!["profile","me"].includes(parts[1])) return unavailable();
  if (!current()) return;
  if (!access) return unavailable("Войдите в подтверждённый аккаунт студента, чтобы открыть свой профиль.");
  if (parts.length===2 || (parts.length===4 && parts[2]==="collections" && Object.hasOwn(collections,parts[3]))) {
    return displayProfile({student:null,token:"",section:parts[3] || "",base:HOME,query:""},current,access);
  }
  const role = await access;
  if (!current()) return;
  if (role !== "student") return unavailable("Войдите в подтверждённый аккаунт студента, чтобы открыть свой профиль.");
  if (parts.length===3 && parts[2]==="edit") return profileEditor(current);
  if (["project","certificate"].includes(parts[2])) {
    if (parts.length===4 && parts[3]==="new") return entryEditor(parts[2],null,current);
    if (parts.length===5 && uuid.test(parts[3]) && parts[4]==="edit") return entryEditor(parts[2],parts[3],current);
  }
  return unavailable();
}

export { renderStudents };
