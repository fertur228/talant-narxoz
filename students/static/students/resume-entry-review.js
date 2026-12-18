import {monthDateField, bindMonthDates, readMonthDates, monthDateError} from "./month-dates.mjs";

// Review one local match. The caller supplies the stable per-block request ID
// and updates the visible portfolio only after the authenticated save succeeds.
(() => {
  const normalize = value => value.trim().replace(/\s+/g, " ");
  const labelOf = {
    bio: "Предлагаемый текст", title: "Название", issuer: "Организация, выдавшая сертификат", issued_on: "Дата выдачи", expires_on: "Дата истечения срока действия",
    started_on: "Дата начала", ended_on: "Дата окончания",
    description: "Описание проекта и личного вклада", status: "Статус проекта",
    skills: "Связанные навыки", external_url: "Внешняя ссылка",
  };
  function field(name, control, required = false) {
    const id = "ri-entry-" + name;
    return `<div class="form-field ri-entry-field" data-field="${name}">
      <label for="${id}">${labelOf[name]}${required ? " *" : ""}</label>
      ${control}
      <p id="${id}-error" class="ri-entry-error" hidden></p>
    </div>`;
  }
  function dateField(name, value) {
    return monthDateField(name, labelOf[name], value);
  }

  function input(name, type, extra = "") {
    return `<input name="${name}" id="ri-entry-${name}" type="${type}" ${extra}>`;
  }

  function open({host, entry, requestId, save, onSaved, onCancel, onBusyChange, onBioConflict, dictionary = [], currentBio = ""}) {
    const bio = entry.kind === "about";
    const passages = bio ? entry.passages : null;
    const project = entry.kind === "project";
    const data = entry.fields || {};
    const details = project
      ? field("description", '<textarea name="description" id="ri-entry-description" maxlength="3000" rows="4"></textarea>') +
        field("status", '<select name="status" id="ri-entry-status"><option value="active">В работе</option><option value="done">Завершён</option></select>') +
        dateField("started_on", data.started_on) + dateField("ended_on", data.ended_on)
      : field("issuer", input("issuer", "text", 'required maxlength="200"'), true) +
        dateField("issued_on", data.issued_on) + dateField("expires_on", data.expires_on);

    host.classList.add("ri-entry-host");
    const form = document.createElement("form");
    form.className = "ri-entry-review";
    form.noValidate = true;
    form.dataset.kind = entry.kind;
    const submitLabel = () => bio ? (currentBio ? "Заменить текст" : "Добавить в «О себе»")
      : project ? "Добавить проект" : "Добавить сертификат";
    form.setAttribute("aria-label", bio ? "Проверка раздела «О себе»" : project ? "Проверка проекта" : "Проверка сертификата");
    form.innerHTML = `<div class="ri-entry-scroll">
      <aside class="ri-entry-reference">
        <details class="ri-entry-source"><summary>Фрагмент резюме</summary><p></p></details>
        ${bio ? '<section class="ri-entry-current"><h3>О себе сейчас</h3><p></p></section>' : ""}
      </aside>
      <fieldset class="ri-entry-fields">
        ${passages?.length ? `<div class="form-field ri-entry-field">
          <label for="ri-entry-passage">Фрагмент для «О себе»</label>
          <select id="ri-entry-passage" name="passage"><option value="" disabled selected>Выберите фрагмент резюме</option></select>
        </div>` : ""}
        ${bio ? field("bio", '<textarea name="bio" id="ri-entry-bio" rows="6" required aria-describedby="ri-bio-count"></textarea><span id="ri-bio-count" class="ri-length"></span>', true) : `
        ${field("title", input("title", "text", 'required maxlength="200"'), true)}
        ${details}
        ${field("skills", `<div class="ri-entry-tags"></div><div class="ri-skill-add">
          ${input("skills", "text", 'list="ri-skill-options" maxlength="255" autocomplete="off" placeholder="Название навыка"')}
          <datalist id="ri-skill-options"></datalist>
          <button type="button" data-add-skill aria-label="Добавить навык">Добавить</button></div>`)}
        ${field("external_url", input("external_url", "url", 'maxlength="1000" placeholder="https://…"'))}`}
      </fieldset></div>
      <div class="ri-entry-actions">
        <p hidden class="ri-entry-error" data-save-error role="alert" tabindex="-1"></p>
        <button type="button" data-entry-cancel class="tn-btn tn-btn--secondary">Отмена</button>
        <button type="submit" class="tn-btn">${submitLabel()}</button>
      </div>`;
    host.replaceChildren(form);
    const source = form.querySelector("details");
    source.open = matchMedia("(min-width: 760px)").matches;
    source.querySelector("p").textContent = entry.sourceText || "";
    source.hidden = Boolean(passages?.length);
    const find = selector => form.querySelector(selector);
    const fields = form.elements;
    bindMonthDates(form);
    function countBio() {
      const length = [...fields.bio.value].length;
      const count = find("#ri-bio-count");
      count.textContent = length + " / 300";
      count.classList.toggle("ri-entry-error", length > 300);
    }
    function showCurrentBio() {
      const section = find(".ri-entry-current");
      section.hidden = !currentBio;
      section.querySelector("p").textContent = currentBio;
    }
    if (bio) {
      showCurrentBio();
      fields.bio.value = passages?.length ? "" : data.bio || "";
      fields.bio.oninput = countBio;
      if (fields.passage) {
        const options = document.createDocumentFragment();
        passages.forEach((text, index) => {
          const plain = text.replace(/\s+/g, " ").trim();
          const caption = plain.length > 100 ? plain.slice(0, 98) + "…" : plain;
          options.append(new Option(caption, String(index)));
        });
        fields.passage.append(options);
        fields.passage.onchange = () => {
          const selected = passages[Number(fields.passage.value)];
          fields.bio.value = selected;
          source.querySelector("p").textContent = selected;
          source.hidden = false;
          countBio();
          errorFor("bio");
          generalError.hidden = true;
        };
      }
      countBio();
    } else {
      for (const name of ["title", project ? "description" : "issuer", "external_url"]) fields[name].value = data[name] || "";
      if (project) fields.status.value = data.status === "done" ? "done" : "active";
    }

    const names = new Map();
    for (const value of data.skills || []) {
      const label = normalize(value);
      if (label) names.set(label.toLowerCase(), label);
    }
    const skillInput = fields.skills;
    const options = find("datalist"), tags = find(".ri-entry-tags");
    const skillAction = find("[data-add-skill]");
    const generalError = find("[data-save-error]");
    const submit = find("[type=submit]"), back = find("[data-entry-cancel]");
    const group = find("fieldset");
    let busy = false;

    function errorFor(name, message = "") {
      const control = fields[name];
      if (!control) return;
      if (control.type === "hidden") return monthDateError(form, name, message);
      const error = find("#ri-entry-" + name + "-error");
      error.textContent = message;
      error.hidden = !message;
      if (message) {
        control.setAttribute("aria-invalid", "true");
        control.setAttribute("aria-describedby", name === "bio" ? "ri-bio-count " + error.id : error.id);
      } else {
        control.removeAttribute("aria-invalid");
        if (name === "bio") control.setAttribute("aria-describedby", "ri-bio-count");
        else control.removeAttribute("aria-describedby");
      }
      return control;
    }

    function drawTags() {
      tags.replaceChildren();
      for (const [key, label] of names) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.title = button.ariaLabel = "Убрать навык «" + label + "»";
        button.onclick = () => {
          names.delete(key);
          drawTags();
          errorFor("skills");
          skillInput.focus();
        };
        tags.append(button);
      }
      skillAction.disabled = !skillInput.value.trim();
    }
    function addSkill() {
      if (!skillInput) return true;
      const label = normalize(skillInput.value);
      if (!label) return true;
      const key = label.toLowerCase();
      if (label.length > 255 || (!names.has(key) && names.size >= 100)) {
        errorFor("skills", label.length > 255 ? "Сократите название навыка до 255 символов." : "Можно выбрать до 100 навыков.");
        skillInput.focus();
        return false;
      }
      if (!names.has(key)) names.set(key, label);
      skillInput.value = "";
      options.replaceChildren();
      drawTags();
      errorFor("skills");
      return true;
    }
    if (skillInput) {
      drawTags();
      skillAction.onclick = () => { addSkill(); skillInput.focus(); };
      skillInput.onkeydown = event => {
        if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); addSkill(); }
      };
      skillInput.oninput = () => {
        const term = normalize(skillInput.value).toLowerCase();
        skillAction.disabled = !term;
        options.replaceChildren();
        if (!term) return;
        for (const row of dictionary) {
          if (names.has(row[0].toLowerCase()) || !row.some(label => label.toLowerCase().includes(term))) continue;
          options.append(new Option(row[0]));
          if (options.childElementCount === 12) break;
        }
      };
    }
    function cancel() {
      if (!busy) onCancel();
    }
    back.onclick = cancel;
    form.addEventListener("input", event => {
      const name = event.target.closest(".ri-entry-field")?.dataset.field;
      if (name in labelOf) errorFor(name);
      generalError.hidden = true;
    });
    function values(dates) {
      const value = name => fields[name].value.trim();
      if (bio) return {kind: "about", bio: value("bio")};
      const entryData = {
        kind: entry.kind, title: value("title"), skills: [...names.values()], external_url: value("external_url"), ...dates,
      };
      if (project) Object.assign(entryData, {description: value("description"), status: value("status")});
      else entryData.issuer = value("issuer");
      return entryData;
    }
    function validate(value) {
      const errors = {};
      if (bio) {
        if (!value.bio) errors.bio = "Введите текст, который хотите добавить в «О себе».";
        else if ([...fields.bio.value].length > 300) errors.bio = "Сократите текст до 300 символов.";
        return errors;
      }
      if (!value.title) errors.title = project ? "Введите название проекта." : "Введите название сертификата.";
      if (!project && !value.issuer) errors.issuer = "Укажите организацию, выдавшую сертификат.";
      for (const [key, max] of Object.entries({title: 200, issuer: 200, description: 3000, external_url: 1000})) {
        if (value[key]?.length > max) errors[key] = "Сократите значение до " + max + " символов.";
      }
      if (value.external_url && !errors.external_url) {
        let link;
        try { link = new URL(value.external_url); } catch { /* Report alongside the field below. */ }
        if (!link || !/^https?:\/\//i.test(value.external_url) || link.username || link.password || /\s/.test(value.external_url)) {
          errors.external_url = "Введите полную ссылку с https:// или http:// без пробелов и данных входа.";
        }
      }
      return errors;
    }
    function showFields(errors) {
      let first;
      for (const [name, text] of Object.entries(errors)) {
        if (!(name in labelOf) || !fields[name]) continue;
        const control = errorFor(name, Array.isArray(text) ? text.join(" ") : text);
        first ??= control;
      }
      first?.focus();
      return Boolean(first);
    }
    function setBusy(value) {
      busy = value;
      group.disabled = back.disabled = submit.disabled = value;
      form.setAttribute("aria-busy", String(value));
      submit.textContent = value ? "Сохраняем…" : submitLabel();
      onBusyChange?.(value);
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (busy || !addSkill()) return;
      generalError.hidden = true;
      const dates = readMonthDates(form);
      const result = values(dates.values);
      if (showFields({...validate(result), ...dates.errors})) return;
      setBusy(true);
      let saved;
      try {
        const payload = {entry: result, request_id: requestId};
        if (bio) payload.expected = currentBio;
        saved = await save(payload);
      } catch (error) {
        setBusy(false);
        if (!form.isConnected) return;
        const message = error?.message;
        let current = error?.current;
        if (bio && error?.code === "PT409" && typeof error.details === "string") {
          try { current = JSON.parse(error.details).current; } catch { /* Use the server message. */ }
        }
        if (bio && typeof current === "string") {
          currentBio = current;
          showCurrentBio();
          onBioConflict?.(current);
          submit.textContent = submitLabel();
          generalError.textContent = current
            ? "Раздел «О себе» изменился. Сверьте его текущий текст и подтвердите замену."
            : "Текст «О себе» в профиле удалён. Проверьте предложенный текст и подтвердите добавление.";
          generalError.hidden = false;
          generalError.focus();
          return;
        }
        const errors = error?.errors || (error?.details && {[error.details]: message});
        if (errors && showFields(errors)) return;
        generalError.textContent = message && /[а-яё]/i.test(message) ? message :
          "Не удалось подтвердить сохранение. Ваши правки здесь. Попробуйте добавить запись ещё раз.";
        generalError.hidden = false;
        submit.focus();
        return;
      }
      setBusy(false);
      if (form.isConnected) onSaved(saved, result);
    });
    (fields.passage || (bio ? fields.bio : fields.title)).focus({preventScroll: true});
    return {get busy() {return busy;}, cancel};
  }
  window.TalantResumeEntryReview = {open};
})();
