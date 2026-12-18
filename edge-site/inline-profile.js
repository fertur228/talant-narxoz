// Fields shared by the full profile editor and the editors embedded in its cards.
import {html, humanError, skillPicker} from "./shared.js";
import {validContactEmail, validContactPhone} from "../students/static/students/contact-values.mjs";

export const contactFields = {
  linkedin: {label: "LinkedIn", host: "linkedin.com", example: "https://www.linkedin.com/in/…"},
  telegram: {label: "Telegram", host: "t.me", example: "https://t.me/…"},
  github: {label: "GitHub", host: "github.com", example: "https://github.com/…"},
  phone: {label: "Телефон", type: "tel", max: 40, example: "+7 (700) 123-45-67"},
  contact_email: {label: "Электронная почта", type: "email", max: 254, example: "name@example.com"},
};
export const contactHint = "Укажите контакты, которые хотите показать читателям профиля.";

export function contactAttributes(name) {
  const {type = "url", max = 500, example} = contactFields[name];
  return `type="${type}" maxlength="${max}" autocapitalize="none" spellcheck="false" placeholder="${example}"${type === "url" ? "" : ` autocomplete="${type}"`}`;
}

export function normalizeContacts(data) {
  for (const [name, {host}] of Object.entries(contactFields)) {
    if (!(name in data)) continue;
    const value = data[name].trim();
    if (!value) { data[name] = ""; continue; }
    if (name === "phone") {
      if (!validContactPhone(value)) {
        return {name, message: "Введите от 7 до 15 цифр. Можно использовать + в начале номера, пробелы, скобки и дефисы."};
      }
      data[name] = value;
      continue;
    }
    if (name === "contact_email") {
      if (!validContactEmail(value)) {
        return {name, message: "Введите электронную почту в формате name@example.com."};
      }
      data[name] = value;
      continue;
    }
    let link;
    try { link = new URL(value); } catch { /* The message below describes the expected address. */ }
    let message;
    if (!link || !["https:", "http:"].includes(link.protocol) || ![host, `www.${host}`].includes(link.hostname)
        || link.username || link.password || link.port || !link.pathname.slice(1)) {
      message = `Введите ссылку на профиль на ${host}.`;
    } else if (name === "github") {
      const login = link.pathname.replace(/^\/|\/$/g, "");
      if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(login) || link.search || link.hash) {
        message = "Укажите ссылку в формате https://github.com/username.";
      } else data.github = `https://github.com/${login}`;
    } else data[name] = link.href;
    if (message) return {name, message};
  }
  return null;
}

function contactField(section, name, value) {
  const {label} = contactFields[name];
  const id = `inline-${section}-${name}`;
  return `<div class="form-field"><label for="${id}">${label}</label>
    <input id="${id}" name="${name}" ${contactAttributes(name)} value="${html(value)}">
    <p hidden id="${id}-error" class="form-errors" data-error-for="${name}" role="alert"></p></div>`;
}

export async function openInlineFields({host, section, person, onSave, onCancel}) {
  const original = {};
  let fields;
  switch (section) {
    case "about":
      fields = `<div class="form-field"><label for="inline-bio">Короткое био</label>
        <textarea id="inline-bio" name="bio" maxlength="300" rows="4">${html(person.bio)}</textarea>
        <small class="editor-counter" data-count>${(person.bio || "").length} / 300</small></div>`;
      break;
    case "skills":
      fields = '<div data-skills data-label="Навыки студента"></div>';
      break;
    case "sharing":
      fields = `<label class="edge-check"><input type="checkbox" name="enabled" ${person.share_token ? "checked" : ""}>Разрешить просмотр по ссылке</label>
        <p class="pf-meta">После отключения прежняя ссылка перестанет работать.</p>`;
      break;
    default: {
      const names = section === "github" ? ["github"] : Object.keys(contactFields);
      fields = (section === "contacts" ? `<small class="pf-meta">${contactHint}</small>` : "") + names.map(name => {
        original[name] = person[name] || "";
        return contactField(section, name, original[name]);
      }).join("");
    }
  }
  host.innerHTML = `<form novalidate><fieldset class="pf-inline-fields">${fields}</fieldset>
    <p class="form-errors" role="alert" data-request-error hidden></p>
    <div class="editor-commands"><button class="editor-command primary-edit" type="submit">Сохранить</button>
    <button class="editor-command" type="button" data-cancel>Отмена</button></div></form>`;
  const form = host.querySelector("form");
  const cancel = form.querySelector("[data-cancel]");
  const submit = form.querySelector("[type=submit]");
  const error = form.querySelector("[data-request-error]");
  const fieldset = form.querySelector("fieldset");
  cancel.addEventListener("click", onCancel);
  if (section === "about") {
    form.elements.bio.addEventListener("input", () => {
      form.querySelector("[data-count]").textContent = form.elements.bio.value.length + " / 300";
    });
  }
  submit.disabled = true;
  const pickerReady = section === "skills" ? skillPicker(form.querySelector("[data-skills]"), person.manual_skills) : null;
  form.querySelector("textarea, input")?.focus({preventScroll: true});
  // Prevent even an implicit Enter submit while the original selection loads.
  let ready = false, picker;
  function showFieldError(name, message) {
    const input = form.elements.namedItem(name);
    const note = form.querySelector(`[data-error-for="${name}"]`);
    note.hidden = false; note.textContent = message;
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", note.id);
    if (!fieldset.disabled) input.focus();
  }
  form.addEventListener("input", event => {
    const input = event.target;
    if (input.getAttribute("aria-invalid") !== "true") return;
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-describedby");
    input.closest(".form-field").querySelector("[data-error-for]").hidden = true;
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!ready || form.hasAttribute("aria-busy")) return;
    const data = Object.fromEntries(new FormData(form));
    if (section === "skills") data.skills = picker.value();
    if (section === "sharing") data.enabled = form.elements.enabled.checked;
    if (section === "contacts" || section === "github") {
      // Both cards can edit GitHub. Submit only the contacts changed in this draft.
      for (const key of Object.keys(original)) {
        if (data[key] === original[key]) delete data[key];
      }
      const invalid = normalizeContacts(data);
      if (invalid) {
        showFieldError(invalid.name, invalid.message);
        return;
      }
    }
    error.hidden = true;
    form.setAttribute("aria-busy", "true");
    fieldset.disabled = submit.disabled = cancel.disabled = true;
    submit.textContent = "Сохраняем…";
    try { await onSave(data); }
    catch (problem) {
      if (Object.hasOwn(original, problem?.details)) showFieldError(problem.details, humanError(problem));
      else {
        error.textContent = humanError(problem);
        error.hidden = false;
      }
    } finally {
      form.removeAttribute("aria-busy");
      fieldset.disabled = submit.disabled = cancel.disabled = false;
      submit.textContent = "Сохранить";
      if (form.isConnected && document.activeElement === document.body) {
        (form.querySelector('[aria-invalid="true"]') || submit).focus({preventScroll: true});
      }
    }
  });
  picker = await pickerReady;
  ready = true;
  submit.disabled = false;
}
