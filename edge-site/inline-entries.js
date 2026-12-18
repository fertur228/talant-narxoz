import {onViewRemoved} from "./view-lifetime.js";
import {html, humanError, notify} from "./shared.js";

export function bindEntryDialogs(root, edit, refresh) {
  root.addEventListener("click", event => {
    const trigger = event.target.closest("button[data-entry-kind]");
    if (!trigger || event.defaultPrevented) return;
    const {entryKind: kind, entryId: id} = trigger.dataset;
    const noun = kind === "project" ? "проект" : "сертификат";
    const addSelector = `button[data-entry-kind="${kind}"]:not([data-entry-id])`;
    const restoreFocus = () => (id && root.querySelector(`button[data-entry-id="${CSS.escape(id)}"]`)) || root.querySelector(addSelector);
    let release;
    const modal = window.TalantEntryDialog.open({onClose: () => release?.(), title: `${id ? "Редактировать" : "Добавить"} ${noun}`, trigger, restoreFocus});
    release = onViewRemoved(root, modal.close);
    const current = () => root.isConnected && modal.dialog.open;
    async function load() {
      modal.body.innerHTML = '<p role="status">Открываем форму…</p>';
      try {
        await edit(kind, id, current, {
          host: modal.body,
          onCancel: modal.close,
          async onSaved(message) {
            const refreshed = await refresh(kind);
            modal.close();
            if (refreshed) notify(message);
          },
        });
      } catch (error) {
        if (!current()) return;
        modal.body.innerHTML = `<p class="form-errors" role="alert">${html(humanError(error))}</p>
          <button type="button" class="editor-command" data-retry>Повторить</button>`;
        const retry = modal.body.querySelector("[data-retry]");
        retry.onclick = load;
        retry.focus({preventScroll: true});
      }
    }
    void load();
  });
}

export function dialogEntryForm(host, title, sections, editing) {
  const form = document.createElement("form");
  form.className = "inline-entry-form";
  form.setAttribute("aria-label", title);
  form.noValidate = true;
  form.innerHTML = `<fieldset class="inline-entry-fields">${sections}</fieldset>
    <p role="alert" tabindex="-1" data-form-errors data-form-feedback></p>
    <div class="inline-entry-actions" data-entry-actions>
      ${editing ? '<button class="editor-command tn-entry-remove" type="button" data-delete aria-label="Удалить запись" title="Удалить запись"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/></svg><span>Удалить запись</span></button>' : ""}
      <button class="editor-command" type="button" data-cancel>Отмена</button>
      <button class="editor-command primary-edit" type="submit">Сохранить</button>
    </div>`;
  host.replaceChildren(form);
  return form;
}
