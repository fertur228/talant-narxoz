function mountTalantCalendar(root) {
  if (!root || root.dataset.calendarMounted) return;
  root.dataset.calendarMounted = "1";
  const lifecycle = new AbortController();
  root.addEventListener("talant:dispose-calendar", () => lifecycle.abort(), {once: true});
  const find = name => root.querySelector("[data-activity-" + name + "]");
  const content = find("content");
  const status = find("state");
  const message = find("message");
  const retry = find("retry");
  const chart = find("days");
  const scroll = find("scroll");
  const scrollHint = find("scroll-hint");
  const tip = find("tip");
  const oneDay = 86400000;
  const longDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const shortMonth = new Intl.DateTimeFormat("ru-RU", { month: "short", timeZone: "UTC" });
  const updatedDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const number = new Intl.NumberFormat("ru-RU");
  const plural = new Intl.PluralRules("ru-RU");
  const contributionNoun = count => ({ one: "вклад", few: "вклада", many: "вкладов" }[plural.select(count)] || "вкладов");
  let days = [];
  let buttons = [];
  let active = -1;
  let inspected = null;
  let sizeObserver;
  let fetching = false;
  let snapshot;

  function showDay(button) {
    inspected = button;
    tip.hidden = !button;
    if (!button) return;
    const cell = button.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    if (cell.right <= viewport.left || cell.left >= viewport.right) {
      tip.hidden = true;
      return;
    }
    tip.textContent = button.getAttribute("aria-label");
    const plot = tip.parentElement.getBoundingClientRect();
    const left = cell.left + cell.width / 2 - plot.left - tip.offsetWidth / 2;
    tip.style.left = Math.max(0, Math.min(plot.width - tip.offsetWidth, left)) + "px";
    tip.style.top = (cell.top - plot.top - tip.offsetHeight - 6) + "px";
  }

  function showMessage(state, text, canRetry) {
    root.dataset.state = state;
    content.hidden = true;
    message.hidden = false;
    status.textContent = text;
    retry.hidden = !canRetry;
  }

  function readDays(values) {
    if (!Array.isArray(values) || !values.length || values.length > 372) throw new Error("Invalid period");
    const parsed = values.map(day => {
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
          || !Number.isSafeInteger(day.count) || day.count < 0
          || !Number.isInteger(day.level) || day.level < 0 || day.level > 4) throw new Error("Invalid day");
      const timestamp = Date.parse(day.date + "T00:00:00Z");
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day.date) {
        throw new Error("Invalid date");
      }
      return { ...day, timestamp };
    }).sort((a, b) => a.timestamp - b.timestamp);
    if (parsed.some((day, index) => index && day.timestamp - parsed[index - 1].timestamp !== oneDay)) {
      throw new Error("Calendar contains missing or duplicate days");
    }
    return parsed;
  }

  // Move the chart, without scrolling the portfolio itself when data first arrives.
  function reveal(button) {
    const area = scroll.getBoundingClientRect();
    const cell = button.getBoundingClientRect();
    if (cell.left < area.left + 2) scroll.scrollLeft += cell.left - area.left - 2;
    if (cell.right > area.right - 2) scroll.scrollLeft += cell.right - area.right + 2;
  }

  function selectDay(index, focus = false) {
    if (index < 0 || index >= days.length) return;
    if (active >= 0) buttons[active].tabIndex = -1;
    active = index;
    const button = buttons[index];
    button.tabIndex = 0;
    reveal(button);
    if (focus) button.focus({ preventScroll: true });
  }

  chart.addEventListener("click", event => {
    const cell = event.target.closest("button[data-date]");
    if (cell) {
      selectDay(Number(cell.dataset.index), true);
      showDay(cell);
    }
  });
  chart.addEventListener("pointerover", event => {
    if (event.pointerType !== "touch") showDay(event.target.closest("button[data-date]"));
  });
  chart.addEventListener("pointerleave", () => showDay(chart.contains(document.activeElement) ? document.activeElement : null));
  chart.addEventListener("focusin", event => showDay(event.target.closest("button[data-date]")));
  chart.addEventListener("focusout", () => showDay(null));
  document.addEventListener("pointerdown", event => {
    if (inspected && !chart.contains(event.target)) showDay(null);
  }, {signal: lifecycle.signal});
  scroll.addEventListener("scroll", () => { if (inspected) showDay(inspected); }, { passive: true });
  chart.addEventListener("keydown", event => {
    if (!event.target.matches("button[data-date]") || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Escape") {
      showDay(null);
      return;
    }
    const index = Number(event.target.dataset.index);
    const keys = { ArrowLeft: index - 7, ArrowRight: index + 7, ArrowUp: index - 1,
      ArrowDown: index + 1, Home: 0, End: days.length - 1 };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    selectDay(Math.min(days.length - 1, Math.max(0, keys[event.key])), true);
  });

  function render(payload) {
    const focusDate = chart.contains(document.activeElement) && document.activeElement.dataset.date;
    const selectedDate = days[active]?.date;
    showDay(null);
    days = readDays(payload.days);
    const first = days[0];
    const last = days.at(-1);
    const offset = (new Date(first.timestamp).getUTCDay() + 6) % 7;
    const weeks = Math.ceil((days.length + offset) / 7);
    const total = days.reduce((sum, day) => sum + day.count, 0);
    find("total").textContent = number.format(total);
    find("unit").textContent = contributionNoun(total) + " за период";
    find("range").textContent = longDate.formatRange(first.timestamp, last.timestamp);
    find("empty").hidden = total !== 0;
    root.style.setProperty("--gh-weeks", weeks);

    // Short edge months may contain only one or two days. Keep labels from overlapping.
    const fragment = document.createDocumentFragment();
    let labeledWeek = -4;
    buttons = days.map((day, index) => {
      const position = offset + index;
      const week = Math.floor(position / 7);
      const beginsMonth = index === 0 || day.date.endsWith("-01");
      const roomForLabel = weeks - week >= 2 && week - labeledWeek >= 3;
      if (beginsMonth && roomForLabel) {
        const label = document.createElement("span");
        label.className = "gh-month";
        label.setAttribute("aria-hidden", "true");
        label.style.gridArea = "1 / " + (week + 1);
        label.textContent = shortMonth.format(day.timestamp);
        fragment.append(label);
        labeledWeek = week;
      }
      const button = document.createElement("button");
      button.className = "gh-day";
      button.type = "button";
      button.dataset.date = day.date;
      button.dataset.level = day.level;
      button.dataset.index = index;
      button.style.gridArea = (position % 7 + 2) + " / " + (week + 1);
      button.tabIndex = -1;
      button.setAttribute("aria-label", longDate.format(day.timestamp) + " · " + number.format(day.count) + " " + contributionNoun(day.count));
      fragment.append(button);
      return button;
    });
    chart.replaceChildren(fragment);
    const stale = find("stale");
    stale.hidden = !payload.stale;
    if (payload.stale) {
      const timestamp = Date.parse(payload.updated_at);
      stale.textContent = Number.isFinite(timestamp)
        ? "GitHub временно недоступен. Показаны данные на " + updatedDate.format(timestamp) + "."
        : "GitHub временно недоступен. Показана сохранённая версия.";
    }
    root.dataset.state = "ready";
    active = -1;
    content.hidden = false;
    message.hidden = true;

    let previousWidth = 0;
    function fit() {
      const width = scroll.clientWidth;
      if (!width || width === previousWidth) return;
      previousWidth = width;
      const minimum = width < 550 ? 24 : 13;
      const size = Math.min(28, Math.max(minimum, (width - 4 - (weeks - 1) * 3) / weeks));
      root.style.setProperty("--gh-cell", size + "px");
      scrollHint.hidden = scroll.scrollWidth <= width + 1;
      if (active >= 0) reveal(buttons[active]);
      if (inspected) showDay(inspected);
    }
    fit();
    const index = days.findIndex(day => day.date === (focusDate || selectedDate));
    selectDay(index < 0 ? days.length - 1 : index, Boolean(focusDate));
    // Fitting the square cells also changes the observed height. Write the new
    // cell size on the next frame, outside the observer's delivery cycle.
    sizeObserver?.disconnect();
    sizeObserver = new ResizeObserver(() => {
      if (scroll.clientWidth !== previousWidth) requestAnimationFrame(fit);
    });
    sizeObserver.observe(scroll);
  }

  lifecycle.signal.addEventListener("abort", () => sizeObserver?.disconnect(), {once: true});

  async function load() {
    if (fetching || lifecycle.signal.aborted) return;
    fetching = true;
    const refreshing = root.dataset.state === "ready";
    if (!refreshing) showMessage("loading", "Загружаем календарь GitHub…", false);
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, 15000);
    lifecycle.signal.addEventListener("abort", abort, {once: true});
    try {
      const url = new URL(root.dataset.url, location.origin);
      if (url.origin !== location.origin) throw new Error("Invalid calendar source");
      const response = await fetch(url, { signal: controller.signal, credentials: "same-origin",
        redirect: "error", headers: { Accept: "application/json" } });
      if (response.status === 403 || response.status === 404) {
        showMessage("unavailable", "Доступ к календарю закрыт. Обновите страницу портфолио.", false);
        return;
      }
      if (!response.ok) throw new Error("Calendar service unavailable");
      const payload = await response.json();
      if (lifecycle.signal.aborted || (!root.isConnected && !root.closest("[data-tn-retained]"))) return;
      if (payload.state === "not_found") {
        showMessage("not_found", "Указанный профиль GitHub не найден.", false);
      } else if (payload.state === "ready") {
        const next = JSON.stringify([payload.days, payload.stale, payload.stale && payload.updated_at]);
        if (!refreshing || snapshot !== next) render(payload);
        snapshot = next;
      } else {
        throw new Error("Calendar unavailable");
      }
    } catch {
      if (lifecycle.signal.aborted) return;
      if (refreshing) {
        const stale = find("stale");
        stale.textContent = "Не удалось обновить календарь. Показаны ранее загруженные данные.";
        stale.hidden = false;
        snapshot = null;
      } else {
        showMessage("unavailable", "Не удалось загрузить календарь GitHub. Попробуйте ещё раз.", true);
      }
    } finally {
      fetching = false;
      lifecycle.signal.removeEventListener("abort", abort);
      clearTimeout(timeout);
    }
  }

  retry.addEventListener("click", load);
  root.addEventListener("talant:refresh-calendar", load);
  find("fallback").hidden = true;
  load();
}
window.TalantGitHubActivity = {mount: mountTalantCalendar};
if (window.TalantWorkspace?.register) window.TalantWorkspace.register(main => mountTalantCalendar(main.querySelector("[data-github-activity]")));
else mountTalantCalendar(document.querySelector("[data-github-activity]"));
