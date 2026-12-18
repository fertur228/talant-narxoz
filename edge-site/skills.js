import { sb, html, notify, showPage } from "./shared.js";

const labelOf = (row) => row.name_ru || row.name;

function message(error, fallback) {
  return /[А-Яа-яЁё]/.test(error?.message || "") ? error.message : fallback;
}

async function rpc(name, params) {
  const { data, error } = await sb.rpc(name, params);
  if (error) throw error;
  return data;
}

function addButton(text, className, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", handler);
  return button;
}

export async function skillPicker(root, initialIds = [], options = {}) {
  const selected = new Map(initialIds.map(value => typeof value === "string"
    ? [value, "Выбранный навык"] : [value.id, labelOf(value)]));
  const single = options.single ?? root.dataset.single === "1";
  const create = options.allowCreate ?? root.dataset.create !== "false";
  const excluded = options.exclude ?? root.dataset.exclude;
  const uid = "skills-" + crypto.randomUUID();
  root.classList.add("skill-picker");
  root.innerHTML = `<div class="skill-chips"></div>
    <input id="${uid}" type="search" role="combobox" aria-label="${html(root.dataset.label || "Поиск навыков")}"
      autocomplete="off" aria-autocomplete="list" aria-expanded="false" aria-controls="${uid}-results"
      maxlength="255" placeholder="Начните вводить название">
    <small class="skill-status" aria-live="polite"></small>
    <div class="skill-suggestions" id="${uid}-results" role="listbox" aria-label="Варианты навыков" hidden></div>`;
  const input = root.querySelector("input");
  const chips = root.querySelector(".skill-chips");
  const list = root.querySelector(".skill-suggestions");
  const status = root.querySelector(".skill-status");
  let generation = 0;
  let active = -1;
  let timer;
  let saving = false;

  function close() {
    clearTimeout(timer);
    generation += 1;
    active = -1;
    list.hidden = true;
    list.replaceChildren();
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }
  function change() {
    renderChips();
    root.dispatchEvent(new Event("change", { bubbles: true }));
    input.focus();
  }
  function renderChips() {
    chips.replaceChildren();
    for (const [id, name] of selected) {
      const chip = addButton(name, "skill-chip", () => {
        selected.delete(id);
        status.textContent = "Навык удалён из выбора.";
        change();
      });
      chip.setAttribute("aria-label", "Убрать навык «" + name + "»");
      chips.append(chip);
    }
  }
  function choose(row) {
    if (single) selected.clear();
    if (selected.size >= 100) {
      status.textContent = "Можно выбрать до 100 навыков.";
      return;
    }
    selected.set(row.id, labelOf(row));
    input.value = "";
    close();
    status.textContent = "Выбран навык «" + labelOf(row) + "».";
    change();
  }
  function option(name, action, className = "") {
    const btn = addButton(name, className, action);
    btn.tabIndex = -1;
    btn.id = uid + "-opt-" + list.childElementCount;
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", "false");
    btn.addEventListener("mousedown", event => event.preventDefault());
    list.append(btn);
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }
  async function createSkill(query) {
    if (saving) return;
    saving = true;
    input.readOnly = true;
    status.textContent = "Добавляем навык…";
    try {
      const rows = await rpc("tn_add_skill", { p_name: query });
      choose(rows[0]);
    } catch (error) {
      status.textContent = message(error, "Не удалось добавить навык. Повторите попытку.");
    } finally {
      saving = false;
      input.readOnly = false;
    }
  }
  async function search(query, ticket) {
    try {
      const rows = await rpc("tn_search_skills", { p_query: query });
      if (ticket !== generation || !root.isConnected) return;
      const available = rows.filter(row => row.id !== excluded && !selected.has(row.id));
      for (const row of available) option(row.name, () => choose(row));
      if (create && !rows.some(row => row.exact)) {
        option("Добавить свой: " + query, () => createSkill(query), "skill-create");
      }
      status.textContent = available.length ? "Вариантов: " + available.length : "Подходящих вариантов нет.";
    } catch {
      if (ticket !== generation) return;
      status.textContent = "Не удалось получить подсказки.";
      option("Повторить поиск", refresh);
    }
  }
  function refresh() {
    close();
    const query = input.value.trim();
    if (!query) { status.textContent = ""; return; }
    status.textContent = "Ищем варианты…";
    const ticket = generation;
    timer = setTimeout(() => search(query, ticket), 150);
  }
  function highlight(index) {
    const buttons = [...list.children];
    active = (index + buttons.length) % buttons.length;
    buttons.forEach((el, idx) => el.setAttribute("aria-selected", String(idx === active)));
    input.setAttribute("aria-activedescendant", buttons[active].id);
    buttons[active].scrollIntoView({ block: "nearest" });
  }
  input.addEventListener("input", refresh);
  input.addEventListener("focus", () => { if (input.value && list.hidden && !saving) refresh(); });
  input.addEventListener("keydown", event => {
    if (saving || event.isComposing) return;
    if (event.key === "Escape") {
      if (input.getAttribute("aria-expanded") === "true") event.preventDefault();
      close();
      status.textContent = "";
    } else if (["ArrowDown", "ArrowUp"].includes(event.key) && list.childElementCount) {
      event.preventDefault();
      highlight(event.key === "ArrowDown" ? active + 1 : active < 0 ? list.childElementCount - 1 : active - 1);
    } else if (event.key === "Enter" && input.value.trim()) {
      event.preventDefault();
      if (active >= 0) list.children[active].click();
      else if (list.childElementCount) highlight(0);
    }
  });
  root.addEventListener("focusout", event => {
    if (!root.contains(event.relatedTarget) && !saving) close();
  });
  root.closest("form")?.addEventListener("submit", event => {
    if (saving) {
      event.preventDefault();
      event.stopImmediatePropagation();
      status.textContent = "Дождитесь добавления навыка.";
    }
  }, true);
  async function loadInitial() {
    if (!selected.size) return;
    const ids = [...selected.keys()];
    const { data, error } = await sb.from("tn_skills").select("id,name,name_ru").in("id", ids);
    if (error) {
      status.textContent = "Не удалось загрузить выбранные навыки. ";
      status.append(addButton("Повторить", "skills-back", loadInitial));
      return;
    }
    for (const row of data) if (selected.has(row.id)) selected.set(row.id, labelOf(row));
    renderChips();
  }
  renderChips();
  await loadInitial();
  return { value: () => [...selected.keys()] };
}

function staffUrl(query = "", page = 1, edit = "") {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  if (edit) params.set("edit", edit);
  return "/university/skills/" + (params.size ? "?" + params : "");
}

function pendingButton(form, pending) {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = pending;
  if (pending) {
    button.dataset.previous = button.textContent;
    button.textContent = "Сохраняем…";
  } else button.textContent = button.dataset.previous;
}

async function editSkill(id, query, page, current) {
  const { data: skill, error } = await sb.from("tn_skills").select("id,name,name_ru,aliases").eq("id", id).maybeSingle();
  if (!current()) return;
  if (error && current.refresh) throw error;
  const back = staffUrl(query, page);
  if (error || !skill) {
    showPage("Справочник навыков", `<h1>Запись недоступна</h1><a href="${html(back)}">К списку навыков</a>`);
    return;
  }
  showPage("Справочник навыков", `<section class="skills-directory skills-detail">
    <a class="skills-back skills-return" href="${html(back)}">К списку навыков</a><h1>${html(labelOf(skill))}</h1>
    <div class="skills-edit-layout">
    <form id="tn-skill-edit" class="skills-card">
      <div class="form-field"><label for="tn-skill-name">Название навыка</label>
        <input id="tn-skill-name" name="name" value="${html(skill.name)}" required maxlength="255" aria-describedby="tn-edit-state"></div>
      <div class="form-field"><label for="tn-skill-ru">Название на русском</label>
        <input id="tn-skill-ru" name="name_ru" value="${html(skill.name_ru || "")}" maxlength="255"></div>
      <div class="form-field"><label for="tn-skill-aliases">Альтернативные написания</label>
        <textarea id="tn-skill-aliases" name="aliases" rows="4" maxlength="10000" aria-describedby="tn-skill-alias-help">${html(skill.aliases.join("\n"))}</textarea>
        <small id="tn-skill-alias-help">Каждый вариант с новой строки.</small></div>
      <p id="tn-edit-state" role="status"></p>
      <div class="skills-commands"><a class="skills-outline" href="${html(back)}">Отмена</a><button class="skills-action" type="submit">Сохранить</button></div>
    </form>
    <form id="tn-skill-merge" class="skills-card skills-merge"><h2>Объединение дублей</h2>
      <p>Все упоминания текущего навыка перейдут в выбранную запись.</p>
      <label id="tn-keep-label">Оставить навык</label><div id="tn-merge-select" data-label="Оставить навык"></div>
      <p role="status"></p><button class="skills-outline" type="submit">Объединить навыки</button>
    </form></div></section>`);
  const form = document.getElementById("tn-skill-edit");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const data = new FormData(form);
    const state = form.querySelector('[role="status"]');
    state.textContent = "";
    pendingButton(form, true);
    try {
      await rpc("tn_edit_skill", { p_id: id, p_name: data.get("name"), p_name_ru: data.get("name_ru"), p_aliases: data.get("aliases").split("\n") });
      if (!form.isConnected) return;
      notify("Навык сохранён.");
      form.closest(".skills-directory").querySelector("h1").textContent = data.get("name_ru").trim() || data.get("name").trim();
    } catch (err) {
      state.textContent = message(err, "Не удалось сохранить навык. Повторите попытку.");
    } finally { pendingButton(form, false); }
  });
  const merge = document.getElementById("tn-skill-merge");
  const keep = await skillPicker(merge.querySelector("#tn-merge-select"), [], { allowCreate: false, single: true, exclude: id });
  merge.querySelector("#tn-keep-label").htmlFor = merge.querySelector("input").id;
  merge.addEventListener("submit", async event => {
    event.preventDefault();
    const target = keep.value()[0];
    const state = merge.querySelector('[role="status"]');
    if (!target) {
      state.textContent = "Найдите и выберите навык, который нужно оставить.";
      merge.querySelector("input").focus();
      return;
    }
    pendingButton(merge, true);
    try {
      await rpc("tn_merge_skills", { p_source: id, p_target: target });
      if (!merge.isConnected) return;
      history.replaceState(null, "", staffUrl(query, page, target));
      window.TalantWorkspace?.urlChanged();
      notify("Навыки объединены. Все связи перенесены.");
      await editSkill(target, query, page, () => merge.isConnected);
    } catch (err) {
      state.textContent = message(err, "Не удалось объединить навыки. Повторите попытку.");
    } finally { pendingButton(merge, false); }
  });
}

const pageSize = 20;
function searchDirectory(term, num) {
  return rpc("tn_search_skills", {p_query: term, p_limit: pageSize + 1, p_offset: (num - 1) * pageSize});
}

export async function renderSkills(path, role, current = () => true) {
  if (!current()) return;
  if (role !== "university") {
    showPage("Справочник навыков", "<h1>Раздел доступен сотрудникам университета</h1>");
    return;
  }
  const params = new URLSearchParams(location.search);
  const query = (params.get("q") || "").slice(0, 255);
  const page = Math.max(1, Math.min(100000, Number.parseInt(params.get("page"), 10) || 1));
  if (params.get("edit")) return editSkill(params.get("edit"), query, page, current);
  const cachedRows = current.refresh ? await searchDirectory(query, page) : null;
  if (!current()) return;
  showPage("Справочник навыков", `<section class="skills-directory"><h1>Справочник навыков</h1>
    <form id="tn-directory-search" class="skills-card skills-search" role="search">
      <label for="tn-directory-query">Поиск по названию или варианту написания</label><div class="skills-search-controls">
      <input type="search" id="tn-directory-query" name="q" value="${html(query)}" maxlength="255" placeholder="Например, Python">
      <button class="skills-action" type="submit">Найти</button><a id="tn-skills-reset" href="/university/skills/" hidden>Сбросить поиск</a></div></form>
    <div id="tn-directory-state" aria-live="polite"></div><div id="tn-directory-list"></div></section>`);
  const form = document.getElementById("tn-directory-search");
  const state = document.getElementById("tn-directory-state");
  const out = document.getElementById("tn-directory-list");
  let ticket = 0;
  async function load(term, num, initialRows = null) {
    const rev = ++ticket;
    state.textContent = "Ищем навыки…";
    document.getElementById("tn-skills-reset").hidden = !term;
    try {
      const rows = initialRows ?? await searchDirectory(term, num);
      if (rev !== ticket || !form.isConnected) return;
      state.textContent = rows.length ? "Страница " + num : "Подходящих навыков нет.";
      out.innerHTML = `<ul class="skills-list">${rows.slice(0,pageSize).map(row =>
        `<li><strong>${html(row.name)}</strong><a href="${html(staffUrl(term,num,row.id))}" class="skills-edit-link" aria-label="Изменить навык «${html(row.name)}»">Изменить</a></li>`).join("")}</ul>
        <nav class="skill-paging" aria-label="Страницы справочника">
        ${num > 1 ? `<a class="skills-outline" href="${html(staffUrl(term,num-1))}">Назад</a>` : ""}
        ${rows.length > pageSize ? `<a class="skills-outline" href="${html(staffUrl(term,num+1))}">Далее</a>` : ""}</nav>`;
    } catch {
      if (rev !== ticket || !form.isConnected) return;
      state.textContent = "Не удалось загрузить справочник. Повторите поиск.";
    }
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    const term = form.elements.q.value.trim();
    history.replaceState(null, "", staffUrl(term));
    window.TalantWorkspace?.urlChanged();
    load(term, 1);
  });
  await load(query, page, cachedRows);
}
