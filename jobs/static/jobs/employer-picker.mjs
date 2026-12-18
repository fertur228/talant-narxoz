// The name is sufficient for saving. Only an explicit choice pins an employer ID.
const normalize = value => value.trim().replace(/\s+/gu, " ").toLowerCase();
const lookupByForm = new WeakMap();

// Paste waits for the same result as the combobox. null means a new company;
// undefined means that the query failed, changed, or needs a choice.
export function currentEmployerLookup(form) {
  return lookupByForm.get(form);
}

function optionDescriptions(rows) {
  const details = rows.map(row => row.website || row.contact ||
    (row.partner === false ? "Аккаунт компании" : "Партнёр университета"));
  const keys = rows.map((row, index) => JSON.stringify([normalize(row.name), details[index]]));
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  return details.map((text, index) => counts.get(keys[index]) === 1 ? text :
    text + " · " + String(rows[index].id).slice(0, 8));
}

export function mountEmployerPicker(root, {search, initial, onChange = () => {}}) {
  const name = root.querySelector("[data-employer-name]");
  const id = root.querySelector("[data-employer-id]");
  const originalId = id.value;
  const list = document.createElement("div");
  list.className = "employer-options";
  list.id = name.id + "-options";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Компании");
  list.hidden = true;
  const hint = document.createElement("small");
  hint.className = "employer-match";
  hint.setAttribute("role", "status");
  name.after(list, hint);
  name.setAttribute("role", "combobox");
  name.setAttribute("aria-controls", list.id);
  name.setAttribute("aria-expanded", "false");
  name.setAttribute("aria-autocomplete", "list");
  name.autocomplete = "off";

  let rows = [], active = -1, generation = 0, timer;
  let allowPopup = false;
  let finishPending;

  function resolved(row) {
    finishPending?.(row);
    finishPending = null;
    lookupByForm.set(name.form, Promise.resolve(row));
  }

  function close() {
    active = -1;
    allowPopup = false;
    list.hidden = true;
    name.setAttribute("aria-expanded", "false");
    name.removeAttribute("aria-activedescendant");
    for (const option of list.children) option.setAttribute("aria-selected", "false");
  }

  function show() {
    if (!rows.length || document.activeElement !== name || !allowPopup) return;
    list.hidden = false;
    name.setAttribute("aria-expanded", "true");
  }

  function select(row) {
    clearTimeout(timer);
    generation++;
    name.value = row.name;
    id.value = row.id;
    name.setCustomValidity("");
    hint.textContent = "Выбрана компания из справочника.";
    close();
    onChange(row);
    resolved(row);
    name.dispatchEvent(new Event("change", {bubbles: true}));
  }

  function lookup(delay) {
    clearTimeout(timer);
    finishPending?.(undefined);
    lookupByForm.set(name.form, new Promise(resolve => { finishPending = resolve; }));
    const ticket = ++generation;
    const query = name.value.trim();
    rows = [];
    list.replaceChildren();
    close();
    allowPopup = true;
    if (!query) { hint.textContent = ""; resolved(null); return; }
    hint.textContent = "Проверяем название…";
    timer = setTimeout(async () => {
      try {
        const result = await search(query);
        if (ticket !== generation || query !== name.value.trim()) return;
        rows = result.rows;
        const matches = rows.filter(row => row.exact ?? normalize(row.name) === normalize(query));
        const count = result.exact_count ?? matches.length;
        const ambiguous = count > 1 || (result.exact_count == null && !result.complete && matches.length > 0);
        const existing = !ambiguous && count === 1 ? matches[0] : null;
        const problem = ambiguous ? "Есть компании с одинаковым названием. Выберите нужную из списка." : "";
        name.setCustomValidity(problem);
        onChange(existing || null);
        resolved(ambiguous ? undefined : existing);
        hint.textContent = problem || (existing ? "Вакансия будет связана с компанией «" + existing.name + "»."
          : "При сохранении добавим «" + query + "» в список компаний университета.");
        const descriptions = optionDescriptions(rows);
        rows.forEach((row, index) => {
          const option = document.createElement("div");
          option.id = list.id + "-" + index;
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", "false");
          const title = document.createElement("strong");
          title.textContent = row.name;
          const description = document.createElement("small");
          description.textContent = descriptions[index];
          option.append(title, description);
          option.addEventListener("pointerdown", event => event.preventDefault());
          option.addEventListener("click", () => select(row));
          list.append(option);
        });
        // A single exact match needs no extra click. Arrow Down can still open it.
        if (!existing || rows.length > 1) show();
      } catch {
        if (ticket !== generation) return;
        resolved(undefined);
        hint.textContent = "Подсказки недоступны. Проверим название при сохранении.";
      }
    }, delay);
  }

  function changed() {
    id.value = "";
    name.setCustomValidity(name.value && !name.value.trim() ? "Введите название компании." : "");
    onChange(null);
    lookup(160);
  }
  name.addEventListener("input", changed);
  name.addEventListener("blur", close);
  name.addEventListener("focus", () => {
    if (!id.value && name.value.trim()) lookup(0);
  });
  name.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape" && !list.hidden) {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!rows.length) return;
      event.preventDefault();
      allowPopup = true;
      show();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      active = active < 0 ? (delta > 0 ? 0 : rows.length - 1) : (active + delta + rows.length) % rows.length;
      [...list.children].forEach((option, index) => option.setAttribute("aria-selected", String(index === active)));
      name.setAttribute("aria-activedescendant", list.children[active].id);
      list.children[active].scrollIntoView({block: "nearest"});
    } else if (event.key === "Enter" && !list.hidden) {
      event.preventDefault();
      if (active >= 0) select(rows[active]);
      else close();
    }
  });
  function restore() {
    if (initial && String(initial.id) === id.value && normalize(initial.name) === normalize(name.value)) {
      hint.textContent = "Выбрана компания из справочника.";
      onChange(initial);
      resolved(initial);
    } else changed();
  }
  name.form?.addEventListener("reset", () => {
    clearTimeout(timer);
    generation++;
    close();
    name.setCustomValidity("");
    rows = [];
    list.replaceChildren();
    // A hidden input mirrors value to defaultValue. Put back the ID paired with the original name.
    id.value = originalId;
    setTimeout(restore);
  });
  restore();
}
