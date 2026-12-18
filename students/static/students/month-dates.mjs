const months = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const isoDate = /^(\d{4})-(0[1-9]|1[0-2])(?:-\d{2})?$/;
const escape = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function years(selected) {
  const latest = new Date().getFullYear() + 30;
  const options = Array.from({length: latest - 1900 + 1}, (_, offset) => String(latest - offset));
  if (selected && !options.includes(selected)) {
    options.push(selected);
    options.sort((a, b) => Number(b) - Number(a));
  }
  return options;
}

export function monthDateField(name, label, value = "") {
  const match = isoDate.exec(value || "");
  const month = match?.[2], year = match?.[1];
  const option = (key, caption, selected) => `<option value="${key}"${key === selected ? " selected" : ""}>${caption}</option>`;
  return `<div class="form-field ri-entry-field" data-field="${name}" data-month-date="${name}">
    <fieldset><legend>${escape(label)}</legend><div class="tn-month-date">
      <label>Месяц<select name="${name}_month"><option value="">Выбрать</option>${months.map((caption, i) => option(String(i + 1).padStart(2, "0"), caption, month)).join("")}</select></label>
      <label>Год<select name="${name}_year"><option value="">Выбрать</option>${years(year).map(key => option(key, key, year)).join("")}</select></label>
    </div></fieldset><input type="hidden" name="${name}" value="${match ? match[0] : ""}">
    <p id="error-${name}" class="form-errors" data-error-for="${name}" role="alert" hidden></p></div>`;
}

export function monthDateError(form, name, message = "") {
  const group = form.querySelector(`[data-month-date="${name}"]`);
  if (!group) return null;
  const error = group.querySelector("[data-error-for]");
  error.textContent = message;
  error.hidden = !message;
  const parts = [...group.querySelectorAll("select")];
  for (const select of parts) {
    if (message) {
      select.setAttribute("aria-invalid", "true");
      select.setAttribute("aria-describedby", error.id);
    } else {
      select.removeAttribute("aria-invalid");
      select.removeAttribute("aria-describedby");
    }
  }
  return parts.find(select => !select.value) || parts[0];
}

export function bindMonthDates(form) {
  for (const group of form.querySelectorAll("[data-month-date]")) {
    const name = group.dataset.monthDate;
    const original = form.elements[name].value;
    const match = isoDate.exec(original);
    const month = form.elements[name + "_month"], year = form.elements[name + "_year"];
    if (match && ![...year.options].some(option => option.value === match[1])) year.add(new Option(match[1], match[1]));
    month.value = match?.[2] || "";
    year.value = match?.[1] || "";
    group.addEventListener("change", () => {
      const chosen = month.value && year.value ? year.value + "-" + month.value : "";
      form.elements[name].value = chosen && original.slice(0, 7) === chosen ? original : chosen;
      for (const field of form.querySelectorAll("[data-month-date]:has(select[aria-invalid=true])")) {
        const key = field.dataset.monthDate;
        monthDateError(form, key, readMonthDates(form).errors[key] || "");
      }
    });
  }
}

export function readMonthDates(form) {
  const values = {}, errors = {};
  for (const group of form.querySelectorAll("[data-month-date]")) {
    const name = group.dataset.monthDate;
    const month = form.elements[name + "_month"].value, year = form.elements[name + "_year"].value;
    if (month && !year) errors[name] = "Выберите год или очистите месяц.";
    if (year && !month) errors[name] = "Выберите месяц или очистите год.";
    values[name] = form.elements[name].value;
  }
  for (const [start, end, message] of [
    ["started_on", "ended_on", "Дата окончания не может быть раньше даты начала."],
    ["issued_on", "expires_on", "Срок действия не может закончиться раньше выдачи сертификата."],
  ]) {
    if (values[start] && values[end] && values[end].slice(0, 7) < values[start].slice(0, 7)) errors[end] = message;
  }
  return {values, errors};
}

const genitiveMonths = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
export function formatEntryMonth(value, genitive = false) {
  const match = isoDate.exec(value || "");
  const names = genitive ? genitiveMonths : months;
  return match ? names[Number(match[2]) - 1].toLowerCase() + " " + match[1] : "";
}
