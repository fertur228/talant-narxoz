// The same native dialog wraps the Django form and the Cloudflare form.
(() => {
  function open({title, trigger, restoreFocus, canClose, onClose}) {
    const dialog = document.createElement("dialog");
    dialog.className = "tn-entry-dialog";
    dialog.setAttribute("aria-labelledby", "tn-entry-dialog-title");
    dialog.innerHTML = `<header class="tn-entry-dialog-head">
      <h2 id="tn-entry-dialog-title"></h2>
      <button class="pf-entry-action" type="button" aria-label="Закрыть окно" title="Закрыть окно" autofocus>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.7"/></svg>
      </button></header><div class="tn-entry-dialog-body"></div>`;
    const body = dialog.querySelector(".tn-entry-dialog-body");
    const heading = dialog.querySelector("h2");
    const setTitle = text => { heading.textContent = text; };
    setTitle(title);

    function close() {
      if (!dialog.open) return;
      window.removeEventListener("talant:workspace-leave", close);
      dialog.close();
      dialog.remove();
      onClose?.();
      const target = restoreFocus?.() || trigger;
      if (!target?.isConnected) return;
      target.focus({preventScroll: true});
      // WebKit may release modal focus on the next frame after a list redraw.
      const needsFocus = () => target.isConnected && document.activeElement === document.body && !document.querySelector("dialog[open]");
      if (needsFocus()) requestAnimationFrame(() => {
        if (needsFocus()) target.focus({preventScroll: true});
      });
    }
    function requestClose() {
      if (body.querySelector('form[aria-busy="true"]') || canClose?.() === false) return;
      close();
    }
    dialog.querySelector("button").addEventListener("click", requestClose);
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      requestClose();
    });
    document.body.append(dialog);
    dialog.showModal();
    window.addEventListener("talant:workspace-leave", close, {once: true});
    return {dialog, body, close, setTitle};
  }
  window.TalantEntryDialog = {open};
})();
