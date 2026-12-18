import {onViewRemoved} from "./view-lifetime.js";

const sectionNames = {
  about: "О себе",
  projects: "Проекты",
  certificates: "Сертификаты",
  skills: "Навыки",
  contacts: "Контакты",
  github: "Активность на GitHub",
  sharing: "Доступ к профилю",
};

export const DEFAULT_SECTION_ORDER = Object.freeze(Object.keys(sectionNames));

export function normalizeSectionOrder(order) {
  const known = Array.isArray(order) ? order.filter(key => DEFAULT_SECTION_ORDER.includes(key)) : [];
  return [...new Set([...known, ...DEFAULT_SECTION_ORDER])];
}

const cardSelector = "[data-profile-section]";
const protectedContent = "a, button, input, select, textarea, label, summary, [contenteditable], [tabindex], [data-inline-editor], p, .pf-entry h3, .pf-tags, .gh-scroll, .pl-tools";
const orderOf = cards => cards.map(card => card.dataset.profileSection);
const sameOrder = (left, right) => left.length === right.length && left.every((key, i) => key === right[i]);

function movedOrder(order, key, to) {
  const next = order.filter(value => value !== key);
  next.splice(to, 0, key);
  return next;
}

// The pointer can start on the card's open surface or its grip. On a touch screen
// only the grip captures the gesture, leaving the rest of the card scrollable.
function bindCardDrag(board, { begin, drop, available }) {
  let tracking = false;
  board.addEventListener("pointerdown", start);

  function start(event) {
    if (tracking || !event.isPrimary || event.button !== 0 || !available()) return;
    const card = event.target.closest(cardSelector);
    if (!card || card.parentElement !== board) return;
    const grip = event.target.closest(".pl-grip");
    if (!grip && (event.pointerType !== "mouse" || card.contains(event.target.closest(protectedContent)))) return;
    if (!grip && (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)) return;

    tracking = true;
    const originX = event.clientX, originY = event.clientY;
    const id = event.pointerId;
    const events = new AbortController();
    const viewRemoved = new MutationObserver(() => { if (!board.isConnected) finish(false); });
    viewRemoved.observe(document.body, {childList: true, subtree: true});
    const options = { signal: events.signal };
    let x = originX, y = originY;
    let ghost, marked, frame = 0;
    const cards = [...board.querySelectorAll(":scope > [data-profile-section]")];
    const sourceIndex = cards.indexOf(card);
    const others = cards.filter(item => item !== card);

    function withinColumn() {
      const bounds = board.getBoundingClientRect();
      return x >= bounds.left - 12 && x <= bounds.right + 12 && y >= bounds.top - 20 && y <= bounds.bottom + 20;
    }

    function slot() {
      const index = others.findIndex(other => {
        const rect = other.getBoundingClientRect();
        return y < rect.top + rect.height / 2;
      });
      return index < 0 ? others.length : index;
    }

    function paint() {
      frame = 0;
      if (!ghost) return;
      const left = Math.max(6, Math.min(x + 14, innerWidth - ghost.offsetWidth - 6));
      const top = Math.max(6, Math.min(y + 14, innerHeight - ghost.offsetHeight - 6));
      ghost.style.left = left + "px";
      ghost.style.top = top + "px";
      if (marked) delete marked.dataset.drop;
      marked = null;
      if (!withinColumn()) return;
      const index = slot();
      if (index !== sourceIndex) {
        const movingDown = index > sourceIndex;
        marked = others[movingDown ? index - 1 : index];
        marked.dataset.drop = movingDown ? "after" : "before";
      }
      const margin = 64;
      const edge = y < margin ? y - margin : Math.max(0, y - innerHeight + margin);
      if (edge) {
        const previous = scrollY;
        window.scrollBy(0, Math.sign(edge) * Math.min(20, Math.ceil(Math.abs(edge) / 3)));
        if (scrollY !== previous) schedule();
      }
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint);
    }

    function move(e) {
      if (e.pointerId !== id) return;
      x = e.clientX; y = e.clientY;
      if (!ghost) {
        if (Math.hypot(x - originX, y - originY) < 6) return;
        if (!available()) return finish(false);
        begin();
        board.setPointerCapture(id);
        board.classList.add("pl-dragging");
        card.classList.add("pl-lifted");
        ghost = document.createElement("div");
        ghost.className = "pl-drag-preview";
        ghost.setAttribute("aria-hidden", "true");
        ghost.textContent = sectionNames[card.dataset.profileSection];
        document.body.append(ghost);
        window.getSelection()?.removeAllRanges();
      }
      e.preventDefault();
      schedule();
    }

    function finish(commit) {
      tracking = false;
      viewRemoved.disconnect();
      events.abort();
      cancelAnimationFrame(frame);
      if (!ghost) return;
      if (marked) delete marked.dataset.drop;
      ghost.remove();
      board.classList.remove("pl-dragging");
      card.classList.remove("pl-lifted");
      if (board.hasPointerCapture(id)) board.releasePointerCapture(id);
      if (commit && withinColumn()) drop(card, slot());
      // A synthetic click following a drag must not activate a handle or a link.
      const stopClick = e => { e.preventDefault(); e.stopImmediatePropagation(); };
      board.addEventListener("click", stopClick, true);
      setTimeout(() => board.removeEventListener("click", stopClick, true), 0);
    }

    window.addEventListener("pointermove", move, { ...options, passive: false });
    window.addEventListener("pointerup", e => {
      if (e.pointerId !== id) return;
      x = e.clientX; y = e.clientY;
      finish(true);
    }, options);
    window.addEventListener("pointercancel", e => { if (e.pointerId === id) finish(false); }, options);
    // Touch initially captures the grip implicitly. Losing that capture is expected
    // when the board takes it. Only cancel if the board itself loses the pointer.
    board.addEventListener("lostpointercapture", e => {
      if (e.pointerId === id && e.target === board) finish(false);
    }, options);
    window.addEventListener("keydown", e => { if (e.key === "Escape") finish(false); }, options);
    window.addEventListener("blur", () => finish(false), options);
    window.addEventListener("pagehide", () => finish(false), options);
    window.addEventListener("scroll", () => { if (ghost) schedule(); }, { ...options, passive: true });
  }
}

export function bindProfileLayout({ container, save, notify }) {
  const cards = () => [...container.querySelectorAll(":scope > [data-profile-section]")];
  const handles = new Map();
  let confirmed = orderOf(cards());
  let saving = false, grabbed = null, toolCard = null;
  const help = document.createElement("span");
  help.className = "visually-hidden";
  help.id = "pl-move-instructions";
  help.textContent = "Перетащите раздел. С клавиатуры нажмите пробел, выберите место стрелками и снова нажмите пробел. Escape отменяет перенос. Стрелка вниз открывает команды раздела.";
  const live = document.createElement("span");
  live.className = "visually-hidden";
  live.setAttribute("role", "status");
  container.before(help, live);
  container.classList.add("pl-board");

  const tools = document.createElement("div");
  tools.className = "pl-tools";
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "Перемещение раздела");
  tools.innerHTML = '<button type="button" class="pl-step" data-move="up">Выше</button><button type="button" class="pl-step" data-move="down">Ниже</button><button type="button" class="pl-reset" data-order-reset>По умолчанию</button>';

  for (const card of cards()) {
    const grip = document.createElement("button");
    const name = sectionNames[card.dataset.profileSection];
    grip.type = "button";
    grip.className = "pl-grip";
    grip.setAttribute("aria-label", "Переместить раздел «" + name + "»");
    grip.setAttribute("aria-describedby", help.id);
    grip.setAttribute("aria-expanded", "false");
    grip.setAttribute("aria-pressed", "false");
    grip.title = "Переместить раздел «" + name + "»";
    handles.set(card.dataset.profileSection, grip);
    card.prepend(grip);
  }

  function apply(order) {
    const focus = container.contains(document.activeElement) && document.activeElement;
    order.forEach((key, index) => {
      const card = handles.get(key).parentElement;
      if (container.children[index] !== card) container.insertBefore(card, container.children[index]);
    });
    if (focus && focus !== document.activeElement && focus.isConnected) focus.focus({ preventScroll: true });
  }

  async function persist(next, key) {
    if (saving || sameOrder(next, confirmed)) return;
    saving = true;
    container.classList.add("pl-saving");
    for (const grip of handles.values()) grip.setAttribute("aria-disabled", "true");
    apply(next);
    const id = "profile-layout";
    notify("Сохраняем порядок…", { id, type: "loading", restoreFocus: handles.get(key) });
    try {
      const result = await save(next);
      confirmed = normalizeSectionOrder(Array.isArray(result) ? result : next);
      apply(confirmed);
      notify("Порядок разделов сохранён.", { id, type: "success" });
    } catch {
      apply(confirmed);
      notify("Не удалось сохранить порядок. Восстановлена прежняя расстановка.", {
        id,
        type: "error",
        action: {
          label: "Повторить",
          onClick: () => {
            if (!container.isConnected) return;
            handles.get(key).focus({ preventScroll: true });
            void persist(next, key);
          },
        },
      });
    } finally {
      saving = false;
      container.classList.remove("pl-saving");
      for (const grip of handles.values()) grip.removeAttribute("aria-disabled");
    }
  }

  function closeTools() {
    if (!toolCard) return;
    handles.get(toolCard.dataset.profileSection).setAttribute("aria-expanded", "false");
    tools.remove();
    toolCard = null;
  }

  function showTools(card, focusCommand) {
    closeTools();
    const key = card.dataset.profileSection;
    const grip = handles.get(key);
    toolCard = card;
    grip.after(tools);
    grip.setAttribute("aria-expanded", "true");
    tools.querySelector('[data-move="up"]').disabled = confirmed[0] === key;
    tools.querySelector('[data-move="down"]').disabled = confirmed.at(-1) === key;
    tools.querySelector("[data-order-reset]").hidden = sameOrder(confirmed, DEFAULT_SECTION_ORDER);
    if (focusCommand) tools.querySelector("button:enabled:not([hidden])")?.focus();
  }

  tools.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.disabled || saving) return;
    const key = toolCard.dataset.profileSection;
    const index = confirmed.indexOf(key);
    const next = button.hasAttribute("data-order-reset") ? DEFAULT_SECTION_ORDER :
      movedOrder(confirmed, key, index + (button.dataset.move === "up" ? -1 : 1));
    closeTools();
    handles.get(key).focus({ preventScroll: true });
    void persist(next, key);
  });

  function releaseKeyboard(commit) {
    if (!grabbed) return;
    const card = grabbed;
    const key = card.dataset.profileSection;
    grabbed = null;
    card.classList.remove("pl-lifted");
    handles.get(key).setAttribute("aria-pressed", "false");
    const draft = orderOf(cards());
    if (commit && !sameOrder(draft, confirmed)) {
      void persist(draft, key);
    } else {
      apply(confirmed);
      live.textContent = commit ? "Порядок разделов не изменился." : "Перемещение отменено.";
    }
  }

  container.addEventListener("keydown", event => {
    if (event.key === "Escape" && toolCard) {
      const grip = handles.get(toolCard.dataset.profileSection);
      closeTools(); grip.focus(); event.preventDefault(); return;
    }
    const grip = event.target.closest(".pl-grip");
    if (!grip) return;
    const card = grip.closest(cardSelector), key = card.dataset.profileSection;
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      if (event.repeat || saving || container.classList.contains("pl-dragging")) return;
      if (grabbed) return releaseKeyboard(true);
      closeTools();
      grabbed = card;
      card.classList.add("pl-lifted");
      grip.setAttribute("aria-pressed", "true");
      live.textContent = "Перемещается раздел «" + sectionNames[key] + "». Выберите место стрелками.";
      return;
    }
    if (!grabbed) {
      if (event.key === "ArrowDown" && !saving) {
        event.preventDefault(); showTools(card, true);
      }
      return;
    }
    if (event.key === "Tab" || event.key === "Escape") {
      releaseKeyboard(false);
      if (event.key === "Escape") event.preventDefault();
      return;
    }
    const draft = orderOf(cards()), index = draft.indexOf(key);
    const positions = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: draft.length - 1 };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    const to = Math.max(0, Math.min(draft.length - 1, positions[event.key]));
    if (to !== index) {
      apply(movedOrder(draft, key, to));
      grip.focus({ preventScroll: true });
      grip.scrollIntoView({ block: "nearest" });
    }
    live.textContent = sectionNames[key] + ". Позиция " + (to + 1) + " из " + draft.length + ".";
  });
  container.addEventListener("click", event => {
    const grip = event.target.closest(".pl-grip");
    if (!grip || saving) return;
    if (grabbed) releaseKeyboard(false);
    const card = grip.closest(cardSelector);
    if (card === toolCard) closeTools(); else showTools(card, false);
  });
  const lifecycle = new AbortController();
  const options = {signal: lifecycle.signal};
  onViewRemoved(container, () => lifecycle.abort());
  document.addEventListener("pointerdown", event => {
    if (!container.isConnected) return;
    if (toolCard && !tools.contains(event.target) && !handles.get(toolCard.dataset.profileSection).contains(event.target)) closeTools();
    if (grabbed) releaseKeyboard(false);
  }, {...options, capture: true});
  document.addEventListener("focusin", event => {
    if (!container.isConnected) return;
    if (toolCard && !tools.contains(event.target) && event.target !== handles.get(toolCard.dataset.profileSection)) closeTools();
  }, options);
  container.addEventListener("focusout", () => {
    // Moving a focused card in the DOM can transiently blur its grip.
    queueMicrotask(() => {
      if (grabbed && document.activeElement !== handles.get(grabbed.dataset.profileSection)) releaseKeyboard(false);
    });
  });
  window.addEventListener("blur", () => releaseKeyboard(false), options);
  window.addEventListener("pagehide", () => { closeTools(); releaseKeyboard(false); }, options);
  bindCardDrag(container, {
    available: () => !saving && !grabbed,
    begin: closeTools,
    drop: (card, index) => void persist(movedOrder(confirmed, card.dataset.profileSection, index), card.dataset.profileSection),
  });
}
