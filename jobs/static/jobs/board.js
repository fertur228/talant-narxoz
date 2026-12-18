function mountJobBoard(main, signal) {
  const board = main.querySelector("#board-search");
  if (!board) return;
  board.elements.namedItem("sort").addEventListener("change", () => board.requestSubmit());

  const typeList = main.querySelector(".type-list");
  let pendingTypeFocus = false;
  board.addEventListener("talant:search-updated", () => {
      if (pendingTypeFocus) typeList.querySelector("[aria-current]")?.focus({preventScroll: true});
  });
  board.addEventListener("talant:form-end", () => { pendingTypeFocus = false; });

  typeList.addEventListener("click", event => {
      const link = event.target.closest(".type-select");
      if (!link || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      pendingTypeFocus = document.activeElement === link;
      board.elements.kind.value = new URL(link.href).searchParams.get("kind") || "";
      board.requestSubmit();
  });

  const disclosure = main.querySelector(".extra-filters");
  const filterToggle = disclosure.querySelector("summary");
  disclosure.addEventListener("toggle", () => {
      filterToggle.setAttribute("aria-expanded", String(disclosure.open));
  });
  disclosure.addEventListener("keydown", event => {
      if (event.key === "Escape" && disclosure.open) {
          disclosure.open = false;
          filterToggle.focus();
      }
  });

  const storageKey = "talant.vacancies.return";
  const grid = main.querySelector(".vacancy-grid");
  grid.addEventListener("click", (event) => {
      const card = event.target.closest(".vacancy-card");
      if (!card || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      try {
          sessionStorage.setItem(storageKey, JSON.stringify({
              id: card.id,
              href: card.href,
              offset: card.getBoundingClientRect().top,
          }));
      } catch {
          // The return URL still restores the filters and anchors the selected card.
      }
  });

  function restore(event) {
      if (!board.isConnected) return;
      const historyReturn = event.detail?.back || event.persisted || performance.getEntriesByType("navigation")[0]?.type === "back_forward";
      if (!location.hash.startsWith("#vacancy-") && !historyReturn) return;
      let saved;
      try {
          saved = JSON.parse(sessionStorage.getItem(storageKey));
      } catch {
          return;
      }
      if (!saved || (location.hash.startsWith("#vacancy-") && location.hash !== "#" + saved.id)) return;
      const card = document.getElementById(saved.id);
      if (!card || card.href !== saved.href) return;
      // Wait until fonts have settled before matching the original on-screen position.
      document.fonts.ready.then(() => requestAnimationFrame(() => {
          card.focus({preventScroll: true});
          window.scrollBy({top: card.getBoundingClientRect().top - saved.offset, behavior: "instant"});
      }));
  }
  window.addEventListener("pageshow", restore, {signal});
  window.addEventListener("talant:workspace-show", restore, {signal});

  const skill = board.elements.namedItem("skill");
  const choices = document.getElementById(skill.getAttribute("list"));
  let pending;
  let delay;
  skill.addEventListener("input", () => {
      clearTimeout(delay);
      pending?.abort();
      choices.replaceChildren();
      const term = skill.value.trim();
      if (!term) return;
      delay = setTimeout(async () => {
          pending = new AbortController();
          const url = new URL(skill.dataset.suggestUrl, window.location.origin);
          url.searchParams.set("q", term);
          try {
              const response = await fetch(url, {signal: pending.signal});
              if (!response.ok) return;
              const data = await response.json();
              if (skill.value.trim() === term) {
                  choices.replaceChildren(...data.results.map(item => new Option(item.name, item.name)));
              }
          } catch {
              // Manual text filtering remains available when suggestions are unavailable.
          }
      }, 180);
  });
}
if (window.TalantWorkspace) window.TalantWorkspace.register(mountJobBoard);
else mountJobBoard(document);
