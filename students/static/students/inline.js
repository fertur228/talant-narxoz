// Profile fields edit in their cards. Collection entries open a dialog over the
// summary or full list, with standard edit URLs as the fallback.
function mountInlineProfile(main, signal) {
  const profile = main.querySelector(".pf-wrap");
  if (!profile) return;
  const headers = {"X-Talant-Inline": "1"};
  const drafts = new WeakMap();
  signal?.addEventListener("abort", () => {
    profile.querySelectorAll("[data-inline-open]").forEach(card => {
      drafts.get(card)?.loader?.abort(); drafts.get(card)?.controls?.abort();
    });
  }, {once:true});
  const firstField = "textarea,input:not([type=hidden]),select:not([hidden])";
  const related = {contacts: ["github"], github: ["contacts"], projects: ["skills"], certificates: ["skills"]};
  const resumeButton = profile.querySelector("[data-resume-open]");
  if (resumeButton) {
    async function json(url, options) {
      const response = await fetch(url, {cache: "no-store", redirect: "error", ...options});
      const data = await response.json();
      if (!response.ok) {
        const error = new Error(data.error || "Не удалось загрузить данные профиля.");
        error.errors = data.errors;
        error.current = data.current;
        throw error;
      }
      return data;
    }
    const endpoint = resumeButton.dataset.importUrl;
    async function post(url, data) {
      const result = await json(url, {
        method: "POST", body: JSON.stringify(data),
        headers: {"Content-Type": "application/json", "X-CSRFToken": resumeButton.dataset.csrf},
      });
      window.TalantWorkspace?.invalidate();
      return result;
    }
    window.TalantResumeLaunch.bind(resumeButton, {
      ownerKey: resumeButton.dataset.owner,
      getProfile: () => json(endpoint, {signal}),
      loadDictionary: ({signal}) => json(resumeButton.dataset.dictionaryUrl, {signal}),
      save: selection => post(endpoint, selection),
      saveEntry: ({entry, request_id, expected}) => entry.kind === "about"
        ? post(resumeButton.dataset.aboutUrl, {bio: entry.bio, expected})
        : post(resumeButton.dataset.entryUrl, {entry, request_id}),
      hasAboutDraft: () => Boolean(profile.querySelector('[data-portfolio-card="about"][data-inline-open]')),
      hasDraft: () => ["skills", "contacts", "github"].some(key =>
        profile.querySelector(`[data-portfolio-card="${key}"][data-inline-open]`)),
      async refresh(result) {
        const response = await fetch(location.href, {cache: "no-store", redirect: "error", signal});
        if (!response.ok) throw new Error();
        if (!profile.isConnected) return;
        const page = new DOMParser().parseFromString(await response.text(), "text/html");
        const updated = {project: ["projects"], certificate: ["certificates"], about: ["about"]};
        for (const key of updated[result.kind] || ["skills", "contacts"]) {
          updateCards(profile.querySelector(`[data-portfolio-card="${key}"]`), page, true);
        }
      }
    });
  }

  function focus(element) {
    if (!element) return;
    element.focus({preventScroll: true});
    const bounds = element.getBoundingClientRect();
    if (bounds.bottom < 0 || bounds.top > innerHeight) element.scrollIntoView({block: "nearest"});
  }

  function cancel(card) {
    const draft = drafts.get(card);
    if (!draft || draft.saving) return;
    draft.loader?.abort();
    draft.controls?.abort();
    draft.panel.remove();
    delete card.dataset.inlineOpen;
    drafts.delete(card);
    focus(card.querySelector(".pf-section-pencil"));
  }

  async function open(card, url) {
    let draft = drafts.get(card);
    if (!draft) {
      const panel = document.createElement("div");
      panel.className = "pf-inline-panel";
      draft = {panel, saving: false};
      drafts.set(card, draft);
      card.dataset.inlineOpen = "";
      card.append(panel);
    }
    draft.loader?.abort();
    draft.controls?.abort();
    const loader = new AbortController();
    draft.loader = loader;
    const panel = draft.panel;
    panel.innerHTML = '<p role="status">Открываем редактор…</p><button type="button" class="tn-btn tn-btn--secondary" data-inline-cancel>Отмена</button>';
    focus(panel.querySelector("button"));
    try {
      const response = await fetch(url, {headers, signal: loader.signal, redirect: "error", cache: "no-store"});
      if (!response.ok) throw new Error();
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const content = page.querySelector("[data-inline-form]");
      if (!content) throw new Error();
      if (loader.signal.aborted) return;
      const focusEditor = panel.contains(document.activeElement);
      panel.replaceChildren(content);
      draft.controls = new AbortController();
      mountForm(content, draft.controls.signal);
      bindSave(content, draft, card.dataset.portfolioCard, page => {
        updateCards(content.closest("[data-portfolio-card]"), page);
        window.TalantNotifications.notify("Изменения сохранены.");
      });
      if (focusEditor) focus(content.querySelector(firstField) || content.querySelector("button"));
    } catch {
      if (loader.signal.aborted) return;
      panel.querySelector("p").textContent = "Не удалось открыть редактор. Проверьте подключение.";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "tn-btn";
      retry.textContent = "Повторить";
      retry.onclick = () => open(panel.closest("[data-portfolio-card]"), url);
      panel.querySelector("button").before(retry);
      if (panel.contains(document.activeElement)) focus(retry);
    }
  }

  function mountForm(form, signal) {
    form.querySelectorAll("[data-skills]").forEach(picker => {
      picker.dispatchEvent(new CustomEvent("talant:mount-picker", {bubbles: true, detail: signal}));
    });
  }

  function clearField(group) {
    if (!group) return;
    group.classList.remove("invalid");
    group.querySelector(".form-errors").hidden = true;
    for (const input of group.querySelectorAll("[aria-invalid]")) {
      input.removeAttribute("aria-invalid");
      const ids = (input.getAttribute("aria-describedby") || "").split(" ").filter(id => id && id !== group.querySelector(".form-errors").id);
      if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
      else input.removeAttribute("aria-describedby");
    }
  }

  function validation(form, errors) {
    let first;
    for (const [name, messages] of Object.entries(errors)) {
      const group = form.querySelector('[data-field="' + CSS.escape(name) + '"]');
      const box = group?.querySelector(".form-errors") || form.querySelector("[data-inline-error]");
      box.textContent = messages.join(" ");
      box.hidden = false;
      if (group) {
        group.classList.add("invalid");
        const field = group.querySelector(firstField);
        if (field) {
          box.id = field.id + "_inline_error";
          field.setAttribute("aria-invalid", "true");
          field.setAttribute("aria-describedby", ((field.getAttribute("aria-describedby") || "") + " " + box.id).trim());
          first ||= field;
        }
      }
    }
    focus(first);
  }

  function updateCards(card, page, modal = false) {
    const key = card.dataset.portfolioCard;
    const active = document.activeElement;
    const returnToPencil = active === document.body || card.contains(active);
    const updated = [];
    const sections = card.hasAttribute("data-complete-collection") ? [key] : [key, ...(related[key] || [])];
    for (const section of sections) {
      const selector = '[data-portfolio-card="' + section + '"]';
      const old = profile.querySelector(selector);
      const next = page.querySelector(selector);
      if (!old || !next || !next.querySelector(".pf-section-pencil,[data-entry-dialog]")) throw new Error();
      updated.push([old, next]);
    }
    for (const [old, next] of updated) {
      const draft = drafts.get(old);
      // If a related section has an open draft, keep it. Cancel will reveal the
      // fresh summary underneath. Field values and selected files stay intact.
      if (draft) {
        if (old === card) {
          draft.controls?.abort();
        } else {
          next.dataset.inlineOpen = "";
          next.append(draft.panel);
          drafts.set(next, draft);
        }
        drafts.delete(old);
      }
      old.dispatchEvent(new Event("talant:dispose-calendar"));
      old.replaceWith(next);
      if (next.matches("[data-github-activity]")) window.TalantGitHubActivity?.mount(next);
      next.dispatchEvent(new Event("talant:mount-attachments", {bubbles: true}));
    }
    if (modal) return;
    if (returnToPencil) focus(updated[0][1].querySelector(".pf-section-pencil"));
    else if (active.isConnected && document.activeElement !== active) active.focus({preventScroll: true});
  }

  function openEntry(trigger) {
    const card = trigger.closest("[data-portfolio-card]");
    const slug = card.dataset.portfolioCard;
    const state = {saving: false};
    const controller = new AbortController();
    const title = trigger.title;
    const modal = window.TalantEntryDialog.open({
      title, trigger, canClose: () => !state.saving, onClose: () => controller.abort(),
      restoreFocus: () => profile.querySelector(`[data-entry-key="${CSS.escape(trigger.dataset.entryKey)}"]`)
        || profile.querySelector(`[data-entry-key="new-${slug}"]`),
    });
    async function load() {
      const body = modal.body;
      body.innerHTML = '<p role="status">Открываем редактор…</p>';
      try {
        const response = await fetch(trigger.href, {headers, signal: controller.signal, cache: "no-store", redirect: "error"});
        if (!response.ok) throw new Error();
        const page = new DOMParser().parseFromString(await response.text(), "text/html");
        const content = page.querySelector("[data-entry-content]");
        if (!content || !content.querySelector("[data-entry-edit]")) throw new Error();
        if (controller.signal.aborted) return;
        body.replaceChildren(content);
        const form = content.querySelector("[data-entry-edit]");
        const confirm = content.querySelector("[data-entry-confirm]");
        mountForm(form, controller.signal);
        form.dispatchEvent(new Event("talant:mount-entry-form", {bubbles: true}));
        form.dispatchEvent(new Event("talant:mount-attachments", {bubbles: true}));
        const saved = (page, deleted) => {
          updateCards(card, page, true);
          modal.close();
          window.TalantNotifications.notify(deleted ? "Запись удалена." : "Запись сохранена.");
        };
        bindSave(form, state, slug, page => saved(page, false));
        form.querySelector("[data-entry-cancel]").onclick = modal.close;
        if (confirm) {
          const remove = form.querySelector("[data-entry-delete]");
          const back = confirm.querySelector("[data-entry-back]");
          remove.onclick = () => {
            form.hidden = true; confirm.hidden = false;
            modal.setTitle("Удалить запись?"); focus(back);
          };
          back.onclick = () => {
            confirm.hidden = true; form.hidden = false;
            modal.setTitle(title); focus(remove);
          };
          bindSave(confirm, state, slug, page => saved(page, true));
        }
        focus(form.elements.title);
      } catch {
        if (controller.signal.aborted) return;
        body.innerHTML = '<p role="alert">Не удалось открыть редактор. Проверьте подключение.</p><button class="tn-btn" type="button">Повторить</button>';
        const retry = body.querySelector("button");
        retry.onclick = load;
        focus(retry);
      }
    }
    load();
  }

  profile.addEventListener("click", event => {
    const action = event.target.closest("[data-inline-url],[data-inline-cancel],[data-entry-dialog]");
    if (!action || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const card = action.closest("[data-portfolio-card]");
    if (!card) return;
    if (action.hasAttribute("data-entry-dialog") && !window.TalantEntryDialog) return;
    event.preventDefault();
    if (action.hasAttribute("data-entry-dialog")) openEntry(action);
    else if (action.hasAttribute("data-inline-cancel")) cancel(card);
    else open(card, action.dataset.inlineUrl || action.href);
  });
  profile.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const card = event.target.closest("[data-inline-open]");
    if (card) { event.preventDefault(); cancel(card); }
  });
  function bindSave(form, draft, section, saved) {
    form.addEventListener("input", event => {
      const group = event.target.closest(".invalid");
      if (group) clearField(group);
    });
    form.addEventListener("submit", async event => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (draft.saving) return;
      const data = new FormData(form);
      if (["contacts", "github"].includes(section)) {
        for (const input of form.querySelectorAll('input[type="url"],input[type="tel"],input[type="email"]')) {
          if (input.value === input.defaultValue) data.delete(input.name);
        }
      }
      const error = form.querySelector("[data-inline-error]");
      error.hidden = true;
      form.querySelectorAll(".invalid").forEach(clearField);
      draft.saving = true;
      form.setAttribute("aria-busy", "true");
      const controls = [...form.elements].filter(control => !control.disabled);
      controls.forEach(control => control.disabled = true);
      const submit = form.querySelector("button[type=submit]");
      const label = submit.textContent;
      submit.textContent = "Сохраняем…";
      let errors;
      try {
        const response = await fetch(form.action, {method: "POST", body: data, headers, redirect: "error"});
        if (response.status === 422) errors = (await response.json()).errors;
        else {
          if (!response.ok) throw new Error();
          const page = new DOMParser().parseFromString(await response.text(), "text/html");
          window.TalantWorkspace?.invalidate();
          if (form.isConnected) saved(page);
        }
      } catch {
        error.textContent = "Не удалось подтвердить сохранение. Данные остались в форме. Попробуйте ещё раз.";
        error.hidden = false;
      } finally {
        draft.saving = false;
        controls.forEach(control => control.disabled = false);
        form.removeAttribute("aria-busy");
        submit.textContent = label;
        if (errors) validation(form, errors);
        else if (form.isConnected) focus(submit);
      }
    });
  }
}
if (window.TalantWorkspace) window.TalantWorkspace.register(mountInlineProfile);
else mountInlineProfile(document);
