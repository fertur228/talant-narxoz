(() => {
  "use strict";

  const notices = new Map();
  const pendingSpeech = new Map();
  let speechTimer = null;
  const iconPaths = {
    success: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM7.5 12l3 3 6-6",
    error: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 7v6m0 3v.1",
    info: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6m0-10v.1",
    warning: "M10.3 3.9a2 2 0 0 1 3.4 0l8.1 14.2a2 2 0 0 1-1.7 3H3.9a2 2 0 0 1-1.7-3ZM12 8.5v5m0 3v.1",
    loading: "M12 2a10 10 0 1 1-9.4 6.6",
  };
  let sequence = 0;

  function host() {
    let region = document.getElementById("notices");
    if (!region) {
      region = document.createElement("div");
      region.id = "notices";
      document.body.append(region);
    }
    region.classList.add("tn-notices");
    region.setAttribute("role", "region");
    region.setAttribute("aria-label", "Уведомления");
    return region;
  }

  function liveRegions() {
    let regions = document.getElementById("tn-notice-live");
    if (!regions) {
      regions = document.createElement("div");
      regions.id = "tn-notice-live";
      regions.className = "visually-hidden";
      for (const role of ["status", "alert"]) {
        const region = document.createElement("div");
        region.setAttribute("role", role);
        region.setAttribute("aria-atomic", "false");
        region.setAttribute("aria-relevant", "additions");
        regions.append(region);
      }
      document.body.append(regions);
    }
    return regions;
  }

  function announce(id, text, type) {
    const regions = liveRegions();
    pendingSpeech.set(id, {text, type});
    if (speechTimer !== null) return;
    // Give assistive technology time to register the live regions. Batch simultaneous
    // messages so a second server flash doesn't overwrite the first before it is read.
    speechTimer = setTimeout(() => {
      speechTimer = null;
      const batch = [...pendingSpeech.values()];
      pendingSpeech.clear();
      if (!batch.length) return;
      const role = batch.some(item => item.type === "error") ? "alert" : "status";
      const line = document.createElement("div");
      line.textContent = batch.map(item => item.text).join("\n");
      regions.querySelector(`[role="${role}"]`).append(line);
      setTimeout(() => line.remove(), 7000);
    }, 100);
  }

  function stopTimer(notice) {
    if (notice.timer !== null) {
      clearTimeout(notice.timer);
      notice.remaining = Math.max(0, notice.remaining - (performance.now() - notice.started));
      notice.timer = null;
    }
  }

  function syncTimer(notice) {
    stopTimer(notice);
    if (notice.closing || !Number.isFinite(notice.remaining) || document.hidden ||
        notice.hovered || notice.card.contains(document.activeElement)) return;
    notice.started = performance.now();
    notice.timer = setTimeout(() => dismiss(notice.id), notice.remaining);
  }

  function returnFocus(notice) {
    if (!notice.card.contains(document.activeElement)) return;
    const preferred = typeof notice.restoreFocus === "function" ? notice.restoreFocus() : notice.restoreFocus;
    const other = [...notices.values()].find(item => item !== notice && !item.closing);
    for (const element of [preferred, notice.origin, other?.close, document.getElementById("main")]) {
      if (!element?.isConnected || notice.card.contains(element) || element === document.body) continue;
      element.focus({preventScroll: true});
      if (document.activeElement === element) return;
    }
  }

  function dismiss(id) {
    const notice = notices.get(id);
    if (!notice || notice.closing) return;
    notice.closing = true;
    pendingSpeech.delete(id);
    stopTimer(notice);
    returnFocus(notice);
    notice.entry.inert = true;
    notice.entry.classList.add("tn-toast-entry--leaving");
    function remove() {
      notice.entry.remove();
      notices.delete(id);
    }
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) remove();
    else notice.exitTimer = setTimeout(remove, 180);
  }

  function createNotice(id) {
    const entry = document.createElement("div");
    entry.className = "tn-toast-entry";
    entry.innerHTML = `<div class="tn-toast-clip"><div class="tn-toast">
      <svg class="tn-toast__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path/></svg>
      <div class="tn-toast__body"><div class="tn-toast__message"></div>
        <button class="tn-toast__action" type="button" hidden></button></div>
      <button class="tn-toast__close" type="button" aria-label="Закрыть уведомление">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button></div></div>`;
    const card = entry.querySelector(".tn-toast");
    const notice = {
      id, entry, card,
      message: card.querySelector(".tn-toast__message"),
      icon: card.querySelector(".tn-toast__icon path"),
      action: card.querySelector(".tn-toast__action"),
      close: card.querySelector(".tn-toast__close"),
      origin: document.activeElement,
      remaining: Infinity, timer: null, exitTimer: null, hovered: false, closing: false,
    };
    card.addEventListener("pointerenter", event => {
      if (event.pointerType === "touch") return;
      notice.hovered = true;
      syncTimer(notice);
    });
    card.addEventListener("pointerleave", () => {
      notice.hovered = false;
      syncTimer(notice);
    });
    card.addEventListener("focusin", () => stopTimer(notice));
    card.addEventListener("focusout", () => queueMicrotask(() => syncTimer(notice)));
    notice.close.addEventListener("click", () => dismiss(id));
    notices.set(id, notice);
    return notice;
  }

  function notify(text, options = {}) {
    const id = options.id ?? `toast-${++sequence}`;
    const type = Object.hasOwn(iconPaths, options.type) ? options.type : "success";
    const notice = notices.get(id) ?? createNotice(id);
    stopTimer(notice);
    clearTimeout(notice.exitTimer);
    notice.closing = false;
    notice.entry.inert = false;
    notice.entry.classList.remove("tn-toast-entry--leaving");
    notice.card.dataset.type = type;
    notice.icon.setAttribute("d", iconPaths[type]);
    if (!notice.entry.isConnected) host().prepend(notice.entry);
    notice.message.textContent = text;
    const action = options.action;
    const hasAction = Boolean(action?.label && typeof action.onClick === "function");
    if (!hasAction && document.activeElement === notice.action) notice.close.focus({preventScroll: true});
    notice.action.hidden = !hasAction;
    notice.action.textContent = hasAction ? action.label : "";
    notice.action.onclick = hasAction ? action.onClick : null;
    announce(id, hasAction ? `${text} ${action.label}.` : text, type);
    if (options.restoreFocus !== undefined) notice.restoreFocus = options.restoreFocus;
    const transient = !hasAction && (type === "success" || type === "info");
    const duration = options.duration ?? (transient ? 5000 : Infinity);
    notice.remaining = duration > 0 ? duration : Infinity;
    syncTimer(notice);
    return id;
  }

  document.addEventListener("visibilitychange", () => notices.forEach(syncTimer));
  function mount() {
    liveRegions();
    const messages = document.querySelectorAll("[data-tn-flash]");
    messages.forEach(message => {
      const type = message.dataset.type?.split(/\s+/).find(tag => Object.hasOwn(iconPaths, tag));
      notify(message.textContent.trim(), {type});
      message.remove();
    });
  }
  window.TalantNotifications = {notify, dismiss};
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, {once: true});
  else mount();
})();
