(() => {

  function mountPicker(root, signal) {
    const input = root.querySelector('input[type="search"]');
    const select = root.querySelector("select");
    const results = root.querySelector(".skill-suggestions");
    const chips = root.querySelector(".skill-chips");
    const status = root.querySelector(".skill-status");
    const form = root.closest("form");
    const initialOptions = [...select.options].map(option => option.cloneNode(true));
    let active = -1;
    let generation = 0;
    let timer;
    let saving = false;
    let revision = 0;

    function message(text, error = false) {
      status.textContent = text;
      status.classList.toggle("skill-error", error);
    }

    function closeResults() {
      generation++;
      clearTimeout(timer);
      active = -1;
      input.removeAttribute("aria-activedescendant");
      input.setAttribute("aria-expanded", "false");
      results.removeAttribute("aria-busy");
      results.replaceChildren();
      results.hidden = true;
    }

    function renderChips() {
      chips.replaceChildren();
      for (const option of select.options) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.textContent = option.text;
        chip.setAttribute("aria-label", "Убрать навык " + option.text);
        chip.addEventListener("click", () => {
          option.remove();
          select.dispatchEvent(new Event("change", { bubbles: true }));
          renderChips();
          input.focus();
          message("Навык убран.");
        });
        chips.append(chip);
      }
    }

    function choose(skill) {
      if (root.dataset.single) select.replaceChildren();
      if (![...select.options].some(option => option.value === String(skill.id))) {
        select.add(new Option(skill.name, skill.id, true, true));
      }
      select.dispatchEvent(new Event("change", { bubbles: true }));
      input.value = "";
      closeResults();
      renderChips();
      input.focus();
      message("Навык выбран.");
    }

    function action(label, callback, className = "") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.id = results.id + "-" + results.childElementCount;
      button.tabIndex = -1;
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", "false");
      button.addEventListener("mousedown", event => event.preventDefault());
      button.textContent = label;
      button.addEventListener("click", callback);
      results.append(button);
      results.hidden = false;
      input.setAttribute("aria-expanded", "true");
    }

    function highlight(index) {
      const options = [...results.children];
      if (!options.length) return;
      active = (index + options.length) % options.length;
      options.forEach((option, i) => option.setAttribute("aria-selected", String(i === active)));
      const selected = options[active];
      input.setAttribute("aria-activedescendant", selected.id);
      selected.scrollIntoView({ block: "nearest" });
    }

    async function create(name) {
      if (saving) return;
      saving = true;
      const before = revision;
      input.readOnly = true;
      const button = results.querySelector(".skill-create");
      button.setAttribute("aria-disabled", "true");
      message("Создаём навык…");
      const fields = new FormData();
      fields.set("name", name);
      const csrf = form.querySelector("[name=csrfmiddlewaretoken]")?.value;
      if (csrf) fields.set("csrfmiddlewaretoken", csrf);
      try {
        const response = await fetch(root.dataset.create, { method: "POST", body: fields });
        const skill = await response.json();
        if (before !== revision) return;
        if (response.ok) choose(skill);
        else message(skill.error || "Не удалось создать навык. Повторите добавление.", true);
      } catch {
        if (before === revision) message("Не удалось создать навык. Проверьте соединение и повторите добавление.", true);
      } finally {
        saving = false;
        input.readOnly = false;
        button.removeAttribute("aria-disabled");
      }
    }

    async function search(query, ticket) {
      try {
        const url = new URL(root.dataset.search, location.origin);
        url.searchParams.set("q", query);
        const response = await fetch(url);
        if (!response.ok) throw new Error();
        const { results: skills, exact } = await response.json();
        if (ticket !== generation) return;
        results.removeAttribute("aria-busy");
        const available = skills.filter(skill => String(skill.id) !== root.dataset.exclude
          && ![...select.options].some(option => option.value === String(skill.id)));
        for (const skill of available) action(skill.name, () => choose(skill));
        if (!exact && root.dataset.create) action("Добавить свой: " + query, () => create(query), "skill-create");
        message(available.length ? "Вариантов в списке: " + available.length : "Подходящих вариантов нет.");
      } catch {
        if (ticket !== generation) return;
        results.removeAttribute("aria-busy");
        message("Не удалось загрузить варианты. Проверьте соединение.", true);
        action("Повторить поиск", () => {
          input.focus();
          refresh();
        });
      }
    }

    function refresh() {
      closeResults();
      const query = input.value.trim();
      message(query ? "Ищем варианты…" : "");
      if (query) {
        results.setAttribute("aria-busy", "true");
        const ticket = generation;
        timer = setTimeout(() => search(query, ticket), 160);
      }
    }

    input.addEventListener("input", refresh);
    input.addEventListener("focus", () => {
      if (input.value.trim() && results.hidden && !saving) refresh();
    });
    input.addEventListener("keydown", event => {
      if (saving || event.isComposing) return;
      if (event.key === "Escape" && !results.hidden) {
        event.preventDefault();
        closeResults();
        message("");
        return;
      }
      const count = results.childElementCount;
      if (event.key === "Enter" && input.value.trim()) {
        event.preventDefault();
        if (active >= 0) results.children[active].click();
        else if (count) highlight(0);
        else refresh();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!count) {
          if (input.value.trim()) refresh();
          return;
        }
        const next = event.key === "ArrowDown" ? active + 1 : active < 0 ? count - 1 : active - 1;
        highlight(next);
      } else if (active >= 0 && (event.key === "Home" || event.key === "End")) {
        event.preventDefault();
        highlight(event.key === "Home" ? 0 : count - 1);
      }
    });
    root.addEventListener("focusout", event => {
      if (!root.contains(event.relatedTarget) && event.relatedTarget && !saving) {
        closeResults();
        message("");
      }
    });
    document.addEventListener("pointerdown", event => {
      if (!root.contains(event.target) && !saving && !results.hidden) {
        closeResults();
        message("");
      }
    }, {signal});
    form.addEventListener("submit", event => {
      if (saving) {
        event.preventDefault();
        message("Дождитесь добавления навыка.");
      }
    });
    form.addEventListener("talant:revert", () => {
      revision++;
      select.replaceChildren(...initialOptions.map(option => option.cloneNode(true)));
      input.value = "";
      closeResults();
      renderChips();
      message("");
    });
    signal?.addEventListener("abort", () => { clearTimeout(timer); generation++; revision++; }, {once: true});
    renderChips();
  }
  function mountPage(main, signal) {
    // A saved edit can change the order or remove the last match on a page.
    const directory = main.querySelector(".skills-directory .skills-list");
    if (/^#entry-\d+$/.test(location.hash)) {
      const returned = document.getElementById(location.hash.slice(1))
        || directory?.lastElementChild?.querySelector("a")
        || document.getElementById("skill-search");
      returned?.focus();
    }
    main.querySelectorAll("[data-skills]").forEach(root => mountPicker(root, signal));
  }
  if (window.TalantWorkspace) window.TalantWorkspace.register(mountPage);
  else mountPage(document);
  document.addEventListener("talant:mount-picker", event => mountPicker(event.target, event.detail));
})();
