(() => {
  const main = document.getElementById("main");
  if (!main || !("IntersectionObserver" in window)) return;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const offscreen = new WeakSet();
  const arriving = "landing-arriving";

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const element = entry.target;
      if (!entry.isIntersecting) {
        offscreen.add(element);
        continue;
      }
      observer.unobserve(element);

      // Never dim an item already on screen at startup, or the middle of a
      // freshly reached viewport after an anchor jump or a fast swipe.
      const viewport = entry.rootBounds;
      if (!viewport || !offscreen.has(element) || reduced.matches) continue;
      const box = entry.boundingClientRect;
      const nearEdge = box.top >= viewport.top + viewport.height * .55
        || box.bottom <= viewport.top + viewport.height * .3;
      if (nearEdge && !element.matches(":focus-within, :target")) element.classList.add(arriving);
    }
  });

  main.querySelectorAll("[data-landing-reveal]").forEach(element => observer.observe(element));

  const steps = main.querySelectorAll(".talant-path li");
  if (steps.length) {
    const progress = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.rootBounds) {
          entry.target.toggleAttribute("data-path-reached", entry.boundingClientRect.top <= entry.rootBounds.bottom);
        }
      }
    }, {rootMargin: "0px 0px -40% 0px"});
    steps.forEach(step => progress.observe(step));
  }

  function finish(event) {
    if (event.animationName === "talant-section-enter") event.target.classList.remove(arriving);
  }
  main.addEventListener("animationend", finish);
  main.addEventListener("animationcancel", finish);
  main.addEventListener("focusin", event => {
    event.target.closest("." + arriving)?.classList.remove(arriving);
  });
  function finishAll() {
    main.querySelectorAll("." + arriving).forEach(element => element.classList.remove(arriving));
  }
  reduced.addEventListener("change", finishAll);
  window.addEventListener("hashchange", finishAll);
  window.addEventListener("beforeprint", finishAll);
  window.addEventListener("pagehide", finishAll);
})();
