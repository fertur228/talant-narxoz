import {parseVacancyMessage, suggestionFields} from "./vacancy-message.mjs";
import {currentEmployerLookup} from "./employer-picker.mjs";

const choiceLabels = {
  employment: {part: "Частичная", full: "Полная"},
  work_format: {office: "Офис", remote: "Удалённо", hybrid: "Гибрид"},
  kind: {job: "Работа", internship: "Стажировка"},
  channel: {telegram: "Telegram", email: "Электронная почта", form: "Внешняя форма"},
};

function emitValue(control, value) {
  control.value = value;
  control.dispatchEvent(new Event("input", {bubbles: true}));
  control.dispatchEvent(new Event("change", {bubbles: true}));
}

const companyKey = name => name.trim().replace(/\s+/gu, " ").toLowerCase();
const chosenCompany = form => form.querySelector("[data-employer-name]")?.value.trim() || "";
const differentCompany = (name, suggested) => Boolean(name && suggested && companyKey(name) !== companyKey(suggested));

function fillEmptyFields(form, values) {
  const controls = form.elements;
  const companyName = form.querySelector("[data-employer-name]");
  let count = 0;
  if (companyName && !companyName.value.trim() && values.employer) {
    emitValue(companyName, values.employer);
    count++;
  }

  // Keep the delivery method paired with its address if the editor already
  // changed one of them. Both must agree before either can be suggested.
  const compatibleContact = ["channel", "destination"].every(name => {
    const control = controls.namedItem(name);
    return control && (!control.value || control.value === values[name]);
  });
  for (const [name, value] of Object.entries(values)) {
    if (name === "employer" || (!compatibleContact && ["channel", "destination"].includes(name))) continue;
    const control = controls.namedItem(name);
    if (!control || control.value || control.disabled) continue;
    if (control.tagName === "SELECT" && ![...control.options].some(option => option.value === value)) continue;
    if (control.maxLength > 0 && value.length > control.maxLength) continue;
    emitValue(control, value);
    count++;
  }
  return count;
}

export function mountVacancyPaste(form) {
  const root = form?.querySelector("[data-vacancy-paste]");
  if (!root || root.dataset.ready) return;
  root.dataset.ready = "true";
  root.innerHTML = `
    <details class="vp-panel"><summary>Вставить сообщение партнёра</summary>
      <div class="vp-body">
        <label>Текст сообщения<textarea class="tn-input" rows="4" data-source></textarea></label>
        <button type="button" class="tn-btn tn-btn--secondary" data-parse>Разобрать текст</button>
        <div class="vp-review" hidden>
          <label>Вакансия в сообщении<select class="tn-input" data-candidates></select></label>
          <details class="vp-fields"><summary>Проверить найденные поля</summary><dl></dl></details>
          <p data-warnings hidden></p>
          <button type="button" class="tn-btn tn-btn--secondary" data-apply>Перенести в форму</button>
        </div>
        <p class="vp-notice" role="status" aria-live="polite"></p>
      </div>
    </details>`;
  const source = root.querySelector("[data-source]"), candidates = root.querySelector("[data-candidates]");
  const review = root.querySelector(".vp-review"), notice = root.querySelector(".vp-notice");
  const fields = root.querySelector(".vp-fields"), list = fields.querySelector("dl");
  const warnings = root.querySelector("[data-warnings]"), apply = root.querySelector("[data-apply]");
  let suggestions = [], checkingEmployer = false, queuedSubmit = null;

  function preview() {
    const item = suggestions[Number(candidates.value)];
    if (!item) return;
    const employer = chosenCompany(form);
    const differs = differentCompany(employer, item.values.employer);
    list.replaceChildren();
    for (const [key, label] of Object.entries(suggestionFields)) {
      const text = key === "employer" && employer ? employer : item.values[key];
      if (!text || (key === "company_about" && differs)) continue;
      const name = document.createElement("dt"), value = document.createElement("dd");
      name.textContent = label;
      value.textContent = choiceLabels[key]?.[text] || text;
      list.append(name, value);
    }
    const messages = [];
    if (differs) messages.push("В тексте указана компания «" + item.values.employer +
      "». В форме останется выбранная компания «" + employer + "» и её описание.");
    if (item.oversized.length) messages.push("Сократите текст вручную для полей «" +
      item.oversized.map(key => suggestionFields[key]).join("», «") + "».");
    if (item.ambiguousContact) messages.push("В сообщении несколько контактов. Выберите основной способ отклика в форме.");
    if (item.omitted) messages.push("Часть текста не удалось отнести к разделу. Сверьте поля с исходным сообщением.");
    warnings.textContent = messages.join(" ");
    warnings.hidden = !messages.length;
    apply.disabled = false;
  }
  // The pasted source and draft picker are tools for the editor, not form
  // values. Form listeners should only see changes actually transferred.
  for (const eventName of ["input", "change"]) {
    root.addEventListener(eventName, event => event.stopPropagation());
  }
  source.addEventListener("input", () => {
    review.hidden = true;
    notice.textContent = "";
    suggestions = [];
  });
  root.querySelector("[data-parse]").addEventListener("click", () => {
    review.hidden = true;
    if (source.value.length > 60000) {
      notice.textContent = "Сообщение слишком длинное. Вставьте объявления по частям.";
      source.focus();
      return;
    }
    suggestions = parseVacancyMessage(source.value);
    if (!suggestions.length) {
      notice.textContent = source.value.trim()
        ? "Не удалось выделить вакансию. Добавьте строку «Вакансия: название» или заполните поля вручную."
        : "Вставьте текст объявления в поле выше.";
      source.focus();
      return;
    }
    candidates.replaceChildren(...suggestions.map((item, index) => new Option(item.values.title, String(index))));
    preview();
    fields.open = true;
    review.hidden = false;
    notice.textContent = suggestions.length > 1
      ? `Найдено объявлений: ${suggestions.length}. Выберите одно для этой вакансии.`
      : "Проверьте найденные поля. Перенос заполнит только пустые поля формы.";
    candidates.focus();
  });
  candidates.addEventListener("change", preview);
  form.querySelector("[data-employer-name]")?.addEventListener("change", () => {
    if (!review.hidden) preview();
  });
  form.addEventListener("submit", event => {
    if (!checkingEmployer) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    queuedSubmit = {button: event.submitter};
  }, true);
  apply.addEventListener("click", async () => {
    const item = suggestions[Number(candidates.value)];
    if (!item || checkingEmployer) return;
    // One announcement per vacancy. Transferred values remain editable below.
    review.hidden = true;
    source.readOnly = true;
    root.querySelector("[data-parse]").hidden = true;
    const {company_about: suggestedAbout, ...fieldsToFill} = item.values;
    let count = fillEmptyFields(form, fieldsToFill);
    const company = chosenCompany(form);
    const about = form.elements.namedItem("company_about");
    let message = "";
    if (suggestedAbout && about && !about.value && !differentCompany(company, item.values.employer)) {
      checkingEmployer = true;
      notice.textContent = "Сверяем описание с профилем компании…";
      const match = company ? await currentEmployerLookup(form) : null;
      checkingEmployer = false;
      if (!form.isConnected) return;
      if (companyKey(chosenCompany(form)) !== companyKey(company)) {
        queuedSubmit = null;
      } else if (!about.value) {
        if (match === undefined) {
          queuedSubmit = null;
          message = " Не удалось сверить описание. Проверьте поле «О компании» и сохраните черновик.";
        } else if (!match?.description?.trim() && (about.maxLength < 0 || suggestedAbout.length <= about.maxLength)) {
          emitValue(about, suggestedAbout);
          count++;
        }
      }
    }
    const result = count ? `Заполнено полей: ${count}. Проверьте их перед сохранением.`
      : "Все подходящие поля уже заполнены.";
    notice.textContent = result + message;
    notice.tabIndex = -1;
    notice.focus();
    if (queuedSubmit) {
      const {button} = queuedSubmit;
      queuedSubmit = null;
      form.requestSubmit(button?.form === form ? button : undefined);
    }
  });
}
