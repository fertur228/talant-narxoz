// Shared by the student and company directories on both frontends.
window.TalantCatalogFilters = {
  mount(form) {
    const toggle = form.querySelector(".catalog-filter-button");
    const panel = form.querySelector(".catalog-panel");
    function disclose(open) {
      toggle.setAttribute("aria-expanded", String(open));
      panel.hidden = !open;
    }
    toggle.hidden = false;
    disclose(false);
    toggle.addEventListener("click", () => disclose(panel.hidden));
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        disclose(false);
        toggle.focus();
      }
    });
  },
};
