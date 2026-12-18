// Both profile implementations supply their own authenticated save function.
import { mascotImage } from "/static/mascot.js";

(() => {
  const kinds = { skill: "Навыки", contact: "Контакты" };
  const fields = { github: "GitHub", linkedin: "LinkedIn", telegram: "Telegram", phone: "Телефон", contact_email: "Электронная почта" };
  const normalize = value => String(value).trim().replace(/\s+/g, " ").toLowerCase();
  const loadExtractor = () => import("/static/students/resume-extract.mjs?entries=1");
  const loadWordExtractor = () => import("/static/students/resume-word.mjs?entries=1");
  function documentFormat(file) {
    if (/\.(docx|doc)$/i.test(file.name)) return "word";
    if (/\.pdf$/i.test(file.name)) return "pdf";
    if (file.type === "application/pdf") return "pdf";
    if (["application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].includes(file.type)) return "word";
    return null;
  }
  const errorText = (error, fallback) => {
    const message = typeof error === "string" ? error : error?.message;
    return message && /[а-яё]/i.test(message) ? message : fallback;
  };

  function open(options) {
    if (document.querySelector(".ri-dialog[open]")) return;
    const { trigger, profile, loadDictionary, save, onSaved } = options;
    const existing = new Set(profile.skills.map(normalize));
    const lifetime = new AbortController();
    let documentData;
    let sections;
    let reading;
    let rendering = 0;
    let pageIndex = 0;
    let saving = false;
    let failedFile;
    const selected = new Set();
    const byId = new Map();
    const rows = new Map();
    const modal = window.TalantEntryDialog.open({
      title: "Заполнить из резюме", trigger, canClose: () => !saving,
      onClose() {
        lifetime.abort();
        reading?.abort();
        resizeObserver?.disconnect();
        documentData?.destroy();
        failedFile = null;
      }
    });
    const { dialog, body } = modal;
    dialog.classList.add("ri-dialog");
    body.innerHTML = `
      <div class="ri-filebar">
        <div class="ri-file-intro tn-mascot-state tn-mascot-state--compact">
          <div class="ri-file-copy tn-mascot-copy">
            <strong data-name>Выберите резюме</strong>
            <p data-intro>Выберите, что перенести в профиль. Проекты, сертификаты и текст «О себе» можно проверить и отредактировать.</p>
            <p>PDF, DOCX или DOC до 10 МБ. Файл обрабатывается в вашем браузере.</p>
          </div>
          <span class="ri-file-art">${mascotImage("resume")}</span>
        </div>
        <input type="file" accept=".pdf,.docx,.doc,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword" hidden aria-label="Файл резюме">
        <button class="tn-btn" type="button" data-pick>Выбрать файл</button>
      </div>
      <p class="ri-progress" role="status" hidden></p>
      <p class="ri-ocr-note" role="status" hidden></p>
      <div class="ri-error" hidden><p role="alert"></p><button type="button" data-retry hidden>Повторить</button></div>
      <div class="ri-review" hidden>
        <div class="ri-switch" role="group" aria-label="Просмотр резюме">
          <button type="button" data-pane="pdf" aria-controls="ri-document" aria-pressed="true">Документ</button>
          <button type="button" data-pane="found" aria-controls="ri-found" aria-pressed="false">Найденное</button>
        </div>
        <div class="ri-columns" data-active="pdf">
          <section id="ri-document" class="ri-document" aria-label="Предпросмотр резюме">
            <div class="ri-tools">
              <span class="ri-word-label" hidden>Текст из Word</span>
              <label><span data-page-title>Страница</span> <select data-page aria-label="Страница PDF"></select></label>
              <label data-zoom-control>Масштаб <select data-zoom aria-label="Масштаб PDF">
                <option value="1">По ширине</option><option value="1.5">150%</option><option value="2">200%</option>
              </select></label>
            </div>
            <div class="ri-paper-scroll" tabindex="0" aria-label="Страница резюме с выделениями">
              <div class="ri-sheet"><div class="ri-marks"></div><div class="ri-word-document" hidden></div></div>
            </div>
            <p class="ri-paint-error" hidden><span></span> <button type="button" data-repaint>Повторить</button></p>
            <div class="ri-legend"><span data-kind="skill">Навык</span><span data-kind="contact">Контакт</span><span data-kind="project" hidden>Проект</span><span data-kind="certificate" hidden>Сертификат</span><span data-kind="about" hidden>О себе</span></div>
          </section>
          <section id="ri-found" class="ri-found" aria-labelledby="ri-found-title">
            <h3 id="ri-found-title">Что добавить</h3>
            <p class="ri-help">Нажмите на выделенный фрагмент или выберите его в списке.</p>
            <div class="ri-entries"></div>
            <h4 class="ri-atom-title" hidden>Навыки и контакты</h4>
            <div class="ri-bulk" role="group" aria-label="Выбор групп">
              <button type="button" data-bulk="all">Выбрать всё</button>
              <button type="button" data-bulk="skill">Только навыки</button>
              <button type="button" data-bulk="contact">Только контакты</button>
              <button type="button" data-bulk="none">Снять выбор</button>
            </div>
            <div class="ri-groups"></div>
            <p class="ri-empty" hidden></p>
          </section>
        </div>
      </div>
      <p class="ri-receipt" data-entry-notice role="status" hidden></p>
      <footer class="ri-footer" hidden>
        <p class="ri-count" role="status" aria-live="polite"></p>
        <button class="tn-btn tn-btn--secondary" type="button" data-done hidden>Готово</button>
        <button class="tn-btn" type="button" data-apply>Добавить в профиль</button>
      </footer><div data-review-host hidden></div>`;
    const find = selector => body.querySelector(selector);
    const fileInput = find('input[type="file"]'), pick = find("[data-pick]");
    const review = find(".ri-review"), columns = find(".ri-columns"), groups = find(".ri-groups");
    const footer = find(".ri-footer"), apply = find("[data-apply]");
    find("[data-done]").onclick = modal.close;
    body.addEventListener("click", event => {
      const control = event.target.closest("[data-entry-id]");
      if (control && !reading && !saving) sections?.open(control.dataset.entryId, control);
    });
    dialog.addEventListener("cancel", event => {
      if (!dialog.classList.contains("ri-inspecting")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!saving) sections?.cancel();
    }, {capture: true});
    const progress = find(".ri-progress"), errorBox = find(".ri-error");
    const sheet = find(".ri-sheet"), marks = find(".ri-marks"), paperScroll = find(".ri-paper-scroll");
    const wordDocument = find(".ri-word-document");
    const pageSelect = find("[data-page]"), zoomSelect = find("[data-zoom]");
    const paintError = find(".ri-paint-error"), empty = find(".ri-empty");
    let paintedWidth = 0;
    let resizeTimer;
    const resizeObserver = new ResizeObserver(() => {
      const width = sheet.clientWidth;
      if (!width || !documentData || documentData.format === "word" || width === paintedWidth) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (dialog.open && sheet.clientWidth !== paintedWidth) paint(); }, 90);
    });
    resizeObserver.observe(sheet);
    window.addEventListener("pagehide", modal.close, { once: true, signal: lifetime.signal });
    lifetime.signal.addEventListener("abort", () => clearTimeout(resizeTimer), { once: true });

    function showError(message, file) {
      failedFile = file;
      if (!documentData) {
        const art = find(".ri-file-art");
        const pose = message ? "retry-upload" : "resume";
        if (art.firstElementChild?.dataset.mascot !== pose) art.innerHTML = mascotImage(pose);
      }
      errorBox.querySelector("p").textContent = message;
      find("[data-retry]").hidden = !file;
      errorBox.hidden = !message;
    }
    function setProgress(message) {
      progress.hidden = !message;
      progress.textContent = message;
    }
    function occupied(item) {
      if (item.kind === "skill") return existing.has(normalize(item.value)) ? "Уже в профиле" : "";
      const current = profile.contacts?.[item.field];
      if (!current) return "";
      return normalize(current) === normalize(item.value) ? "Уже в профиле" : "Поле уже заполнено в профиле";
    }
    function switchPane(value) {
      columns.dataset.active = value;
      body.querySelectorAll("[data-pane]").forEach(button => {
        button.setAttribute("aria-pressed", String(button.dataset.pane === value));
      });
    }
    body.querySelectorAll("[data-pane]").forEach(button => {
      button.onclick = () => switchPane(button.dataset.pane);
    });
    function syncSelection() {
      for (const [id, input] of rows) input.checked = selected.has(id);
      for (const mark of sheet.querySelectorAll("button[data-id]")) mark.setAttribute("aria-pressed", String(selected.has(mark.dataset.id)));
      const done = sections?.hasChoices && !selected.size;
      find(".ri-count").textContent = done ? "" : "Выбрано " + selected.size;
      find("[data-done]").hidden = !done;
      apply.hidden = Boolean(done);
      apply.disabled = saving || Boolean(reading) || selected.size === 0;
      find('[data-bulk="none"]').disabled = selected.size === 0;
    }
    function toggle(id) {
      const item = byId.get(id);
      if (saving || reading || !item || occupied(item)) return;
      showError("");
      if (selected.has(id)) selected.delete(id);
      else {
        if (item.kind === "contact") {
          for (const old of selected) if (byId.get(old).field === item.field) selected.delete(old);
        }
        selected.add(id);
      }
      syncSelection();
    }
    function setGroup(kind) {
      showError("");
      const before = new Set(selected);
      selected.clear();
      if (kind !== "none") {
        const candidates = [...byId.values()].filter(item => !occupied(item) && (kind === "all" || item.kind === kind));
        const alternatives = new Map();
        for (const item of candidates) {
          if (item.kind === "contact") alternatives.set(item.field, (alternatives.get(item.field) || 0) + 1);
        }
        // Only one value fits each contact field. Leave ambiguous matches for
        // the student, while keeping a choice they already made by hand.
        for (const item of candidates) {
          if (item.kind === "skill" || alternatives.get(item.field) === 1 || before.has(item.id)) selected.add(item.id);
        }
      }
      syncSelection();
    }
    find(".ri-bulk").onclick = event => {
      const button = event.target.closest("[data-bulk]");
      if (button) setGroup(button.dataset.bulk);
    };

    function buildList() {
      rows.clear();
      groups.replaceChildren();
      const items = [...byId.values()];
      const count = items.length + (sections?.count || 0);
      find('[data-pane="found"]').textContent = "Найденное (" + count + ")";
      find(".ri-help").hidden = count === 0;
      find(".ri-bulk").hidden = items.length === 0;
      find(".ri-atom-title").hidden = !(sections?.hasChoices && items.length);
      empty.hidden = count > 0;
      if (!count) {
        empty.textContent = documentData.hasText ? "Автоматически найти данные профиля не удалось."
          : "В документе нет доступного текста. Выберите резюме, в котором текст можно выделить.";
      }
      for (const [kind, title] of Object.entries(kinds)) {
        const entries = items.filter(item => item.kind === kind);
        const available = entries.filter(item => !occupied(item));
        find('[data-bulk="' + kind + '"]').disabled = !available.length;
        if (!entries.length) continue;
        const section = document.createElement("fieldset");
        const legend = document.createElement("legend");
        legend.textContent = title + " (" + entries.length + ")";
        section.dataset.kind = kind;
        section.append(legend);
        const contactCounts = new Map();
        for (const item of available) {
          if (item.kind === "contact") contactCounts.set(item.field, (contactCounts.get(item.field) || 0) + 1);
        }
        const ambiguous = [...contactCounts].filter(([, n]) => n > 1).map(([field]) => fields[field]);
        if (ambiguous.length) {
          const note = document.createElement("p");
          note.className = "ri-note";
          note.textContent = "Найдено несколько вариантов для поля «" + ambiguous.join("», «") + "». Выберите по одному значению.";
          section.append(note);
        }
        for (const item of entries) {
          const label = document.createElement("label");
          const input = document.createElement("input");
          input.type = "checkbox";
          input.disabled = Boolean(occupied(item));
          input.addEventListener("change", () => toggle(item.id));
          rows.set(item.id, input);
          const content = document.createElement("span");
          const name = document.createElement("strong");
          name.textContent = item.kind === "contact" ? fields[item.field] : item.label;
          content.append(name);
          if (item.kind === "contact") {
            const url = document.createElement("span");
            url.textContent = item.value;
            content.append(url);
          } else if (item.listed && !input.disabled) {
            const origin = document.createElement("small");
            origin.textContent = "Из списка навыков в резюме";
            content.append(origin);
          }
          if (input.disabled) {
            const status = document.createElement("small");
            status.textContent = occupied(item);
            content.append(status);
          }
          label.append(input, content);
          section.append(label);
        }
        groups.append(section);
      }
      find('[data-bulk="all"]').disabled = !items.some(item => !occupied(item));
      syncSelection();
    }

    function markButton(item, onPage) {
      const mark = document.createElement("button");
      mark.type = "button";
      mark.dataset.kind = item.kind;
      mark.dataset.id = item.id;
      const type = item.kind === "skill" ? "Навык" : "Контакт";
      const label = type + " · " + (item.kind === "skill" ? item.label : fields[item.field] + " " + item.value);
      const reason = occupied(item);
      mark.title = reason ? label + " · " + reason : label;
      mark.setAttribute("aria-label", mark.title);
      mark.setAttribute("aria-pressed", String(selected.has(item.id)));
      mark.disabled = Boolean(reason);
      if (onPage.has(item.id)) mark.tabIndex = -1;
      onPage.add(item.id);
      return mark;
    }
    function drawMarks(page) {
      marks.replaceChildren();
      sections?.pdfBlocks(page, marks);
      const onPage = new Set();
      for (const area of page.marks) {
        const item = byId.get(area.id);
        if (!item) continue;
        const mark = markButton(item, onPage);
        mark.style.left = area.x * 100 + "%";
        mark.style.top = area.y * 100 + "%";
        mark.style.width = area.width * 100 + "%";
        mark.style.height = area.height * 100 + "%";
        marks.append(mark);
      }
    }
    function drawParagraphs(paragraphs) {
      const fragment = document.createDocumentFragment();
      const onPage = new Set();
      let previousId, block;
      for (const paragraph of paragraphs) {
        if (paragraph.entryId !== previousId) {
          previousId = paragraph.entryId;
          block = previousId && sections?.wordBlock(previousId);
          if (block) fragment.append(block);
        }
        const line = document.createElement(paragraph.heading ? "h4" : "p");
        let offset = 0;
        for (const area of paragraph.marks) {
          line.append(paragraph.text.slice(offset, area.start));
          const mark = markButton(byId.get(area.id), onPage);
          mark.textContent = paragraph.text.slice(area.start, area.end);
          line.append(mark);
          offset = area.end;
        }
        line.append(paragraph.text.slice(offset));
        (block || fragment).append(line);
      }
      wordDocument.replaceChildren(fragment);
    }
    sheet.onclick = event => { if (event.target.matches("button[data-id]")) toggle(event.target.dataset.id); };

    async function paint() {
      const doc = documentData, width = sheet.clientWidth;
      if (!width || !doc || doc.format === "word") return;
      const version = ++rendering;
      paintedWidth = width;
      const canvas = document.createElement("canvas");
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "Резюме, страница " + (pageIndex + 1));
      sheet.setAttribute("aria-busy", "true");
      try {
        await doc.renderPage(pageIndex + 1, canvas, width);
        if (!dialog.open || version !== rendering) return;
        sheet.querySelector("canvas")?.remove();
        sheet.prepend(canvas);
        marks.hidden = false;
        paintError.hidden = true;
      } catch {
        if (!dialog.open || version !== rendering) return;
        paintError.querySelector("span").textContent = "Не удалось показать страницу PDF.";
        paintError.hidden = false;
      } finally {
        if (dialog.open && version === rendering) sheet.setAttribute("aria-busy", "false");
      }
    }
    function showPage(index) {
      pageIndex = index;
      paintedWidth = 0;
      const page = documentData.pages[index];
      pageSelect.value = String(index);
      sheet.querySelector("canvas")?.remove();
      marks.hidden = true;
      paperScroll.scrollTo(0, 0);
      paintError.hidden = true;
      const word = documentData.format === "word";
      wordDocument.hidden = !word;
      if (word) {
        marks.replaceChildren();
        sheet.style.aspectRatio = "auto";
        sheet.setAttribute("aria-busy", "false");
        drawParagraphs(page.paragraphs);
        return;
      }
      wordDocument.replaceChildren();
      sheet.style.aspectRatio = page.width + " / " + page.height;
      drawMarks(page);
      paint();
    }
    pageSelect.onchange = () => showPage(Number(pageSelect.value));
    zoomSelect.onchange = () => { sheet.style.width = Number(zoomSelect.value) * 100 + "%"; paint(); };
    find("[data-repaint]").onclick = paint;

    async function readFile(file) {
      if (!file || saving) return;
      reading?.abort();
      reading = null;
      setProgress("");
      syncSelection();
      review.inert = false;
      if (!file.size || file.size > 10 * 1024 * 1024) {
        showError(file.size ? "Файл больше 10 МБ. Выберите документ меньшего размера." : "Файл пуст. Выберите другое резюме.");
        return;
      }
      const format = documentFormat(file);
      if (!format) { showError("Выберите резюме в формате PDF, DOCX или DOC."); return; }
      const run = new AbortController();
      reading = run;
      showError("");
      const word = format === "word";
      const formatLabel = word ? "Word" : "PDF";
      setProgress("Читаем " + formatLabel + "…");
      syncSelection();
      review.inert = true;
      try {
        const parserRequest = word ? loadWordExtractor() : (options.loadExtractor || loadExtractor)();
        const [parser, dictionary, {documentSections}] = await Promise.all([parserRequest, loadDictionary({signal: run.signal}), import("/static/students/resume-sections.mjs")]);
        if (run.signal.aborted) return;
        const read = word ? parser.openWordResume : parser.openResume;
        const doc = await read(file, dictionary, {
          signal: run.signal, onProgress: (page, count, stage) => {
            if (run.signal.aborted) return;
            if (stage === "ocr") setProgress("Распознаём текст на изображении · страница " + page + " из " + count);
            else setProgress(word ? "Разбираем текст Word…" : "Разбираем PDF · страница " + page + " из " + count);
          }
        });
        if (run.signal.aborted) { doc.destroy(); return; }
        ++rendering;
        documentData?.destroy();
        documentData = doc;
        const ocrNote = find(".ri-ocr-note");
        ocrNote.hidden = !doc.ocrSkipped?.length;
        ocrNote.textContent = ocrNote.hidden ? "" : "Пропущены страницы " + doc.ocrSkipped.join(", ") + ". Можно загрузить их отдельным PDF или выбрать версию с текстовым слоем.";
        find("[data-entry-notice]").hidden = true;
        sections = documentSections({
          doc, dictionary, profile, modal, save: options.saveEntry, onSaved: options.onEntrySaved, hasAboutDraft: options.hasAboutDraft,
          onBusyChange(busy) {
            saving = busy;
            dialog.querySelector(".tn-entry-dialog-head button").disabled = busy;
          },
          onSkillsAdded(values) {
            if (!values.length) return;
            for (const value of values) existing.add(normalize(value));
            for (const item of byId.values()) if (occupied(item)) selected.delete(item.id);
            buildList();
            for (const mark of sheet.querySelectorAll("button[data-id]")) {
              if (occupied(byId.get(mark.dataset.id))) mark.disabled = true;
            }
          },
        });
        sections.drawList();
        for (const item of find(".ri-legend").querySelectorAll("span")) {
          if (["project", "certificate", "about"].includes(item.dataset.kind)) item.hidden = !sections.hasKind(item.dataset.kind);
        }
        selected.clear();
        byId.clear();
        for (const item of doc.items) byId.set(item.id, item);
        find("[data-name]").textContent = file.name;
        find("[data-intro]").hidden = true;
        pick.textContent = "Другой файл";
        dialog.classList.add("ri-expanded");
        review.hidden = footer.hidden = false;
        switchPane(doc.items.length || sections.hasBlocks ? "pdf" : "found");
        find(".ri-word-label").hidden = !word;
        find("[data-zoom-control]").hidden = word;
        find("[data-page-title]").textContent = word ? "Часть" : "Страница";
        pageSelect.parentElement.hidden = word && doc.pages.length === 1;
        pageSelect.setAttribute("aria-label", word ? "Часть документа Word" : "Страница PDF");
        pageSelect.replaceChildren(...doc.pages.map((page, index) => new Option((index + 1) + " из " + doc.pages.length, index)));
        zoomSelect.value = "1";
        sheet.style.width = "100%";
        buildList();
        showPage(0);
      } catch (error) {
        if (!run.signal.aborted) showError(errorText(error, "Не удалось прочитать резюме. Проверьте файл и попробуйте ещё раз."), file);
      } finally {
        if (reading === run) {
          reading = null;
          review.inert = false;
          setProgress("");
          syncSelection();
        }
      }
    }
    fileInput.onchange = () => {
      const file = fileInput.files[0];
      fileInput.value = "";
      readFile(file);
    };
    pick.onclick = () => fileInput.click();
    find("[data-retry]").onclick = () => readFile(failedFile);

    apply.onclick = async () => {
      if (saving || !selected.size) return;
      const skills = [], contacts = {};
      for (const id of selected) {
        const item = byId.get(id);
        if (item.kind === "skill") skills.push(item.value);
        else contacts[item.field] = item.value;
      }
      if (skills.length > 100) { showError("За один раз можно добавить до 100 навыков. Снимите лишние отметки."); return; }
      showError("");
      saving = true;
      review.inert = true;
      pick.disabled = apply.disabled = true;
      const closeButton = dialog.querySelector(".tn-entry-dialog-head button");
      closeButton.disabled = true;
      apply.textContent = "Сохраняем…";
      let result;
      try {
        result = await save({ skills, contacts });
      } catch (error) {
        if (dialog.open) showError(errorText(error, "Не удалось добавить данные. Попробуйте ещё раз."));
        return;
      } finally {
        saving = false;
        if (dialog.open) {
          review.inert = false;
          pick.disabled = closeButton.disabled = false;
          apply.textContent = "Добавить в профиль";
          syncSelection();
        }
      }
      if (dialog.open) { modal.close(); onSaved?.(result); }
    };
    pick.focus();
    return modal;
  }

  window.TalantResumeImport = { open };
})();
