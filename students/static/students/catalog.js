function mountStudentCatalog(main, signal) {
  const catalog = main.querySelector("#catalog, #company-directory");
  if (!catalog) return;
  window.TalantCatalogFilters.mount(catalog.querySelector("form[role='search']"));
  if (catalog.id !== "catalog") return;

  const positionKey = "talant.studentCatalog.position";
  catalog.addEventListener("click", event => {
    const link = event.target.closest("a[data-portfolio]");
    if (!link) return;
    try {
      sessionStorage.setItem(positionKey, JSON.stringify({
        url: link.dataset.return,
        top: link.closest("li").getBoundingClientRect().top,
      }));
    } catch { /* The ordinary return URL still targets this row. */ }
  });

  async function restore() {
    if (!catalog.isConnected) return;
    if (location.hash === "#catalog-applied") {
      catalog.querySelector(".catalog-chip")?.focus();
      return;
    }
    if (location.hash === "#catalog-name") {
      catalog.querySelector("#catalog-name").focus();
      return;
    }
    const row = document.getElementById(location.hash.slice(1));
    const link = row?.querySelector("[data-portfolio]");
    if (!link) return;
    let position;
    try { position = JSON.parse(sessionStorage.getItem(positionKey)); } catch { /* Optional position. */ }
    await document.fonts.ready;
    link.focus({ preventScroll: true });
    if (position?.url === location.pathname + location.search + location.hash && Number.isFinite(position.top)) {
      window.scrollBy({ top: row.getBoundingClientRect().top - position.top, behavior: "instant" });
    }
  }
  window.addEventListener("pageshow", restore, {signal});
  window.addEventListener("talant:workspace-show", restore, {signal});
}
if (window.TalantWorkspace) window.TalantWorkspace.register(mountStudentCatalog);
else mountStudentCatalog(document);
