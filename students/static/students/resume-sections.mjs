// The document remains open while one candidate is reviewed. The selection
// of individual skills and contacts belongs to the parent dialog.
import "./resume-entry-review.js";
import {manualEntry} from "./resume-entries.mjs";

const types = {
  project: {label: "Проект", group: "Проекты", review: "Проверить проект"},
  certificate: {label: "Сертификат", group: "Сертификаты", review: "Проверить сертификат"},
  about: {label: "О себе", group: "О себе", review: "Проверить текст «О себе»"},
};

async function submissionKey(owner, entry, occurrence) {
  if (!owner || entry.kind === "about") return crypto.randomUUID();
  // Scope reimports to one owner and one source passage. Two identical blocks
  // in the same document can still be confirmed as two distinct records.
  const input = JSON.stringify(["talant/resume-entry/1", owner, entry.kind, entry.sourceText, occurrence]);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))).slice(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join("-");
}

export function documentSections({doc, dictionary, profile, modal, save, onSaved, onBusyChange, onSkillsAdded, hasAboutDraft}) {
  const {dialog, body} = modal;
  const list = body.querySelector(".ri-entries");
  const host = body.querySelector("[data-review-host]");
  const status = body.querySelector("[data-entry-notice]");
  const entries = new Map((doc.entries || []).map(entry => [entry.id, entry]));
  const saved = new Set();
  const keys = new Map();
  const fallback = doc.passages?.length ? {
    id: "manual-about", kind: "about", sourceText: "", fields: {bio: ""}, passages: doc.passages,
  } : null;
  let editor;
  let opening = false;

  function button(entry, appearance) {
    const type = types[entry.kind];
    const node = document.createElement("button");
    const title = entry.fields.title || type.label;
    node.type = "button";
    node.className = appearance;
    node.dataset.entryId = entry.id;
    node.dataset.kind = entry.kind;
    node.setAttribute("aria-label", type.review + (entry.fields.title ? " · " + title : ""));
    if (appearance === "ri-entry-row") {
      const name = document.createElement("strong");
      name.textContent = entry.passages ? "Выбрать фрагмент резюме" : entry.fields.bio || title;
      const action = document.createElement("span");
      action.textContent = "Проверить";
      node.append(name, action);
    }
    if (saved.has(entry.id)) markSaved(node);
    return node;
  }

  function markSaved(node) {
    node.setAttribute("aria-disabled", "true");
    const label = node.dataset.kind === "about" ? "Сохранено" : "Добавлено";
    node.setAttribute("aria-label", label + " · " + types[node.dataset.kind].label);
    const action = node.querySelector("span");
    if (action) action.textContent = label;
  }

  function drawList() {
    list.replaceChildren();
    for (const [kind, type] of Object.entries(types)) {
      const matches = [...entries.values()].filter(entry => entry.kind === kind);
      if (kind === "about" && !matches.length && fallback) matches.push(fallback);
      if (!matches.length) continue;
      const group = document.createElement("section");
      group.dataset.kind = kind;
      const heading = document.createElement("h4");
      heading.textContent = type.group + (kind === "about" ? "" : " (" + matches.length + ")");
      group.append(heading, ...matches.map(entry => button(entry, "ri-entry-row")));
      list.append(group);
    }
    if (doc.sourceLines?.length) list.append(rangePicker());
  }

  function rangePicker() {
    const lines = doc.sourceLines;
    const panel = document.createElement("details");
    panel.className = "ri-manual-range";
    panel.innerHTML = `<summary>Выбрать фрагмент вручную</summary>
      <label>Добавить как<select data-range-kind><option value="project">Проект</option><option value="certificate">Сертификат</option></select></label>
      <label>Начало фрагмента<select data-range-start></select></label>
      <label>Конец фрагмента<select data-range-end></select></label>
      <p class="ri-manual-preview" aria-label="Выбранный текст"></p>
      <p class="ri-manual-error" role="status" hidden></p>
      <button type="button" class="tn-btn tn-btn--secondary">Проверить поля</button>`;
    const start = panel.querySelector("[data-range-start]"), end = panel.querySelector("[data-range-end]");
    const kind = panel.querySelector("[data-range-kind]");
    const preview = panel.querySelector(".ri-manual-preview"), message = panel.querySelector("[role=status]");
    const next = panel.querySelector("button");
    if (doc.sourceTruncated) {
      const limit = document.createElement("p");
      limit.className = "ri-help";
      limit.textContent = "Доступны первые " + lines.length + " строк документа.";
      panel.querySelector("summary").after(limit);
    }
    function options(select, from) {
      const choices = document.createDocumentFragment();
      for (let i = from; i < lines.length; i++) {
        const text = lines[i].text.replace(/\s+/g, " ").trim();
        const caption = text.length > 100 ? text.slice(0, 98) + "…" : text;
        choices.append(new Option(caption + " · " + (i + 1), String(i)));
      }
      select.replaceChildren(choices);
    }
    function selection() { return lines.slice(Number(start.value), Number(end.value) + 1); }
    function showRange() {
      message.hidden = true;
      const rows = selection();
      const length = rows.reduce((sum, row) => sum + row.text.length + 1, 0);
      next.disabled = length > 16000;
      if (next.disabled) {
        preview.textContent = "Фрагмент слишком длинный. Выберите строки одного проекта или сертификата.";
      } else {
        preview.textContent = rows.map(row => row.text).join("\n");
      }
    }
    start.onchange = () => { options(end, Number(start.value)); showRange(); };
    end.onchange = kind.onchange = showRange;
    panel.addEventListener("toggle", () => {
      if (panel.open && !start.options.length) {
        options(start, 0);
        options(end, 0);
        showRange();
      }
    });
    next.onclick = () => {
      const rows = selection();
      const id = "manual-" + kind.value + "-" + start.value + "-" + end.value;
      let entry = manualEntry(kind.value, rows, id);
      if (!entry) {
        message.textContent = "Добавьте в выбранный фрагмент название записи.";
        message.hidden = false;
        return;
      }
      // A range matching an existing automatic block is the same submission.
      const original = entries.get(rows[0].entryId);
      if (original?.kind === entry.kind && original.sourceText === entry.sourceText) entry = original;
      if (saved.has(entry.id)) {
        message.textContent = "Эта запись уже добавлена в профиль.";
        message.hidden = false;
        return;
      }
      if (entry.id === id) {
        let occurrence = 0;
        for (let i = 0; i < Number(start.value); i++) {
          if (rows.every((row, offset) => row.text === lines[i + offset]?.text)) occurrence++;
        }
        entry.occurrence = occurrence;
      }
      entries.set(entry.id, entry);
      open(entry.id, next);
    };
    return panel;
  }

  function pdfBlocks(page, layer) {
    for (const area of page.blocks || []) {
      const entry = entries.get(area.id);
      if (!entry) continue;
      const block = button(entry, "ri-pdf-block");
      block.title = block.getAttribute("aria-label");
      Object.assign(block.style, {
        left: area.x * 100 + "%", top: area.y * 100 + "%",
        width: area.width * 100 + "%", height: area.height * 100 + "%",
      });
      layer.append(block);
    }
  }

  function wordBlock(id) {
    const entry = entries.get(id);
    if (!entry) return null;
    const block = document.createElement("div");
    block.className = "ri-word-block";
    block.dataset.kind = entry.kind;
    const control = button(entry, "ri-block-control");
    control.title = control.getAttribute("aria-label");
    block.append(control);
    return block;
  }

  async function open(id, trigger) {
    const entry = entries.get(id) || (fallback?.id === id ? fallback : null);
    if (!entry || saved.has(id) || editor || opening) return;
    if (entry.kind === "about" && hasAboutDraft?.()) {
      status.textContent = "В карточке «О себе» открыты правки. Сохраните их или отмените перед заменой текста.";
      status.hidden = false;
      return;
    }
    opening = true;
    const returnView = () => {
      editor = null;
      host.replaceChildren();
      host.hidden = true;
      dialog.classList.remove("ri-inspecting");
      modal.setTitle("Заполнить из резюме");
      if (trigger.isConnected) trigger.focus({preventScroll: true});
    };
    try {
      if (!keys.has(id)) {
        let occurrence = 0;
        for (const item of entries.values()) {
          if (item.id === id) break;
          if (item.kind === entry.kind && item.sourceText === entry.sourceText) occurrence++;
        }
        keys.set(id, await submissionKey(profile.ownerKey, entry, entry.occurrence ?? occurrence));
      }
      if (!dialog.open || !trigger.isConnected) return;
      dialog.classList.add("ri-inspecting");
      host.hidden = false;
      modal.setTitle(types[entry.kind].review);
      editor = window.TalantResumeEntryReview.open({
        host, entry, dictionary, requestId: keys.get(id), currentBio: profile.bio || "",
        save, onBusyChange, onCancel: returnView,
        onBioConflict(value) { profile.bio = value; },
        onSaved(result, submitted) {
          if (!dialog.open) return;
          saved.add(id);
          if (entry.kind === "about") profile.bio = result.bio;
          else if (result.created) onSkillsAdded(submitted.skills);
          for (const element of body.querySelectorAll("[data-entry-id]")) {
            if (element.dataset.entryId === id) markSaved(element);
          }
          returnView();
          status.textContent = entry.kind === "about" ? "Раздел «О себе» обновлён."
            : result.created === false ? "Эта запись уже есть в профиле."
            : entry.kind === "project" ? "Проект добавлен в профиль." : "Сертификат добавлен в профиль.";
          status.hidden = false;
          onSaved(result);
        },
      });
    } catch {
      if (dialog.open) {
        returnView();
        status.textContent = "Не удалось открыть проверку полей. Попробуйте ещё раз.";
        status.hidden = false;
      }
    } finally { opening = false; }
  }
  return {
    drawList, pdfBlocks, wordBlock, open,
    cancel() { if (editor) editor.cancel(); },
    hasBlocks: entries.size > 0, count: entries.size,
    hasChoices: entries.size > 0 || Boolean(fallback) || Boolean(doc.sourceLines?.length),
    hasKind: kind => [...entries.values()].some(entry => entry.kind === kind),
  };
}
