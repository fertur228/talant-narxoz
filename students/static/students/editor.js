function mountDirtyEditors(main, signal) {
  function bindAttachment(form) {
    const clearAttachment = form.querySelector("[data-attachment-clear]");
    const attachment = form.elements.namedItem("file");
    if (clearAttachment && attachment) {
      const removeStored = form.elements.namedItem("remove_file");
      attachment.addEventListener("change", () => {
        clearAttachment.hidden = !attachment.files.length;
        if (attachment.files.length && removeStored) removeStored.checked = false;
      });
      clearAttachment.addEventListener("click", () => {
        attachment.value = "";
        attachment.dispatchEvent(new Event("change", { bubbles: true }));
        attachment.focus();
      });
      removeStored?.addEventListener("change", () => {
        if (!removeStored.checked || !attachment.files.length) return;
        attachment.value = "";
        attachment.dispatchEvent(new Event("change", { bubbles: true }));
      });
      form.addEventListener("talant:revert", () => { clearAttachment.hidden = true; });
    }
  }
  document.addEventListener("talant:mount-entry-form", event => {
    if (main.isConnected) bindAttachment(event.target);
  }, {signal});
  for (const form of main.querySelectorAll("form[data-dirty-editor]")) {
    const save = form.querySelector("[data-editor-save]");
    const revert = form.querySelector("[data-editor-revert]");
    const status = form.querySelector("[data-editor-state]");
    if (!save || !revert || !status) continue;
    const bio = form.elements.namedItem("bio");
    const counter = form.querySelector("[data-counter]");
    const bound = form.hasAttribute("data-bound-errors");
    bindAttachment(form);

    function snapshot() {
      return JSON.stringify([...new FormData(form)].filter(([name]) => name !== "csrfmiddlewaretoken")
        .map(([name, value]) => [name, value instanceof File
          ? (value.name ? [value.name, value.size, value.lastModified] : "")
          : value]));
    }
    const saved = snapshot();

    function update() {
      const checking = Boolean(form.querySelector("[data-checking-image]"));
      const dirty = bound || snapshot() !== saved;
      revert.disabled = !dirty && !checking;
      save.disabled = !dirty || checking;
      if (counter && bio) counter.textContent = Array.from(bio.value).length + " / " + bio.maxLength;
      const text = checking ? "Проверяем изображение…" : dirty ? "Есть изменения" : "Изменений нет";
      if (status.textContent !== text) status.textContent = text;
    }
    function lockFields(locked) {
      for (const group of form.querySelectorAll(".form-section-fields")) group.inert = locked;
    }

    form.addEventListener("talant:form-start", () => {
      lockFields(true);
      save.disabled = true;
      revert.disabled = true;
      status.textContent = "Сохраняем…";
    });
    // The shared form handler focuses the invalid field immediately after this event.
    form.addEventListener("talant:form-errors", () => lockFields(false));
    form.addEventListener("talant:form-end", () => {
      lockFields(false);
      update();
    });
    for (const event of ["input", "change", "talant:image-change"]) {
      form.addEventListener(event, () => update());
    }
    revert.addEventListener("click", () => {
      if (bound) {
        location.assign(location.href);
        return;
      }
      form.reset();
      form.dispatchEvent(new Event("talant:revert"));
      form.querySelectorAll('[aria-invalid="true"]').forEach(control => control.removeAttribute("aria-invalid"));
      form.querySelectorAll(".invalid").forEach(field => field.classList.remove("invalid"));
      form.querySelectorAll(".form-errors, [data-form-errors]").forEach(node => {
        node.replaceChildren();
        node.hidden = true;
      });
      const transportError = form.querySelector(".request-error");
      if (transportError) transportError.hidden = true;
      for (const control of form.querySelectorAll("[data-form-error-id]")) {
        const ids = (control.getAttribute("aria-describedby") || "").split(/\s+/)
          .filter(id => id && id !== control.dataset.formErrorId);
        if (ids.length) control.setAttribute("aria-describedby", ids.join(" "));
        else control.removeAttribute("aria-describedby");
        delete control.dataset.formErrorId;
      }
      update();
      window.TalantNotifications.notify("Изменения отменены.", { type: "info" });
      const first = form.querySelector('input:not([type=file],[type=checkbox],[type=radio],[type=hidden]),select:not([hidden]),textarea');
      first?.focus({ preventScroll: true });
    });
    revert.hidden = false;
    update();
  }
}
if (window.TalantWorkspace) window.TalantWorkspace.register(mountDirtyEditors);
else mountDirtyEditors(document);
