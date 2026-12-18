// Authenticated Django pages share a shell. Only this document holds the screen cache.
(() => {
  const owner = document.body.dataset.workspace;
  const boundary = "tn-django-session-change";
  let channel;
  try { channel = new BroadcastChannel(boundary); } catch { /* Storage events also reach other tabs. */ }
  function signalBoundary() {
    if (channel) {
      channel.postMessage("changed");
      return;
    }
    try { localStorage.setItem(boundary, String(Date.now())); } catch { /* Storage is optional. */ }
  }
  // Signing in/out must also retire screens open under the old session in other tabs.
  window.addEventListener("talant:session-changed", signalBoundary);
  if (!owner) return;

  const views = new Map();
  const components = new Map();
  const assets = new Map([...document.head.querySelectorAll('script[src],link[rel="stylesheet"]')]
    .map(node => [node.src || node.href, Promise.resolve()]));
  const urlKey = url => url.pathname + url.search;
  const lifetime = 120000;
  let request;
  let current;
  let pendingTarget;
  let sequence = 0;
  const state = text => { document.getElementById("action-status").textContent = text; };

  function workspaceURL(url) {
    if (url.origin !== location.origin) return false;
    const path = url.pathname;
    if (path === "/" || path === "/accounts/nickname/") return true;
    if (!/^\/(jobs|students|skills)\//.test(path)) return false;
    return !/^\/students\/(s|files)\//.test(path) && !/\/(github|logo)\/$/.test(path)
      && !/^\/skills\/(search|create)\/$/.test(path);
  }

  if (!workspaceURL(new URL(location.href))) return;

  function mayRemember(url) {
    // The university can revoke a representative while their session is active.
    if (owner.endsWith(":company") && /^\/jobs\/(?:manage|company|create|\d+)(?:\/|$)/.test(url.pathname)) return false;
    // Individual third-party portfolios include private contacts and attachments.
    return !url.pathname.startsWith("/students/catalog/");
  }

  function read(doc, url) {
    const main = doc.querySelector("#main");
    if (!main || doc.body.dataset.workspace !== owner) return null;
    return {
      key: urlKey(url), main, title: doc.title, dirty: false, activity: 0, top: 0,
      nav: doc.getElementById("site-nav").innerHTML,
      handle: doc.querySelector(".header-handle")?.textContent,
      css: [...doc.head.querySelectorAll('link[rel="stylesheet"]')].map(node => node.href),
      scripts: [...doc.head.querySelectorAll("script[src]")].map(node => node.src),
      html: main.innerHTML.replace(/name="csrfmiddlewaretoken" value="[^"]+"/g, 'name="csrfmiddlewaretoken"'),
      // Search edits one live form in place. Keep its last server-rendered state for Back.
      searchPage: main.querySelector("form[method=get][data-network-form]") ? main.cloneNode(true) : null,
      received: Date.now(), life: new AbortController(),
    };
  }

  function destroy(view) {
    if (!view) return;
    view.life.abort();
    view.main.querySelectorAll("[data-github-activity]").forEach(node => node.dispatchEvent(new Event("talant:dispose-calendar")));
  }

  function purge() {
    for (const view of views.values()) destroy(view);
    views.clear();
  }

  function retire() {
    ++sequence;
    request?.abort();
    purge();
    document.documentElement.style.visibility = "hidden";
    location.reload();
  }
  channel?.addEventListener("message", retire);
  window.addEventListener("storage", e => { if (e.key === boundary) retire(); });
  window.addEventListener("pagehide", event => {
    purge();
    if (event.persisted) document.documentElement.style.visibility = "hidden";
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) retire();
  });

  function remember(view) {
    if (!view) return;
    const url = new URL(view.key, location.origin);
    if (!mayRemember(url) || view.main.querySelector('[aria-busy=true]') || Date.now() - view.received >= lifetime) {
      destroy(view); return;
    }
    if (views.has(view.key)) destroy(views.get(view.key));
    views.delete(view.key);
    views.set(view.key, view);
    if (views.size > 10) {
      const first = views.keys().next().value;
      destroy(views.get(first));
      views.delete(first);
    }
  }

  function load(src, tag) {
    if (assets.has(src)) return assets.get(src);
    const loaded = new Promise((resolve, reject) => {
      const node = document.createElement(tag);
      node.onload = resolve;
      node.onerror = () => { node.remove(); assets.delete(src); reject(new Error("asset")); };
      if (tag === "link") { node.rel = "stylesheet"; node.href = src; }
      else { node.async = false; node.src = src; }
      document.head.append(node);
    });
    assets.set(src, loaded);
    return loaded;
  }

  function chrome(view) {
    document.title = view.title;
    const menu = document.querySelector('.menu-toggle[aria-expanded=true]');
    menu?.click();
    const navigation = document.getElementById("site-nav");
    // Revalidating the current screen must preserve focus on its navigation links.
    if (navigation.innerHTML !== view.nav) navigation.innerHTML = view.nav;
    const handle = document.querySelector(".header-handle");
    if (handle && view.handle) {
      handle.textContent = view.handle;
      handle.title = view.handle;
      if (view.key === "/accounts/nickname/") handle.setAttribute("aria-current", "page");
      else handle.removeAttribute("aria-current");
      handle.setAttribute("aria-label", view.handle + " — изменить никнейм");
    }
  }

  function display(view, fresh) {
    document.getElementById("main").replaceWith(view.main);
    current = view;
    chrome(view);
    if (fresh) {
      for (const src of view.scripts) components.get(src)?.(view.main, view.life.signal);
    }
    view.main.removeAttribute("aria-busy");
  }

  function position(url, view, back) {
    let target;
    if (url.hash) {
      try { target = document.getElementById(decodeURIComponent(url.hash.slice(1))); } catch { /* optional anchor */ }
    }
    if (target) {
      target.scrollIntoView();
      if (target.matches("input,button,a,[tabindex]")) target.focus({preventScroll:true});
    } else {
      window.scrollTo({top: back ? (history.state?.tnTop ?? view.top) : view.top, behavior:"instant"});
      view.main.focus({preventScroll:true});
    }
    window.dispatchEvent(new CustomEvent("talant:workspace-show", {detail: {back}}));
  }

  function schedule(url, {back=false, afterWrite=false}={}) {
    url = new URL(url, location.href);
    if (!workspaceURL(url)) return false;
    const ticket = ++sequence;
    window.TalantNotifications?.dismiss("workspace-refresh");
    request?.abort();
    request = new AbortController();
    const signal = request.signal;
    const prior = current;
    if (prior) {
      window.dispatchEvent(new Event("talant:workspace-leave"));
      prior.top = scrollY;
      if (!back) history.replaceState({...history.state, tnTop: prior.top}, "");
    }
    if (afterWrite) { purge(); destroy(prior); }
    else remember(prior);
    current = null;
    pendingTarget = url;
    if (!back && url.href !== location.href) history.pushState({tnWorkspace:true}, "", url);
    const key = urlKey(url);
    let preview = views.get(key);
    views.delete(key);
    if (preview && Date.now() - preview.received >= lifetime) { destroy(preview); preview = null; }
    if (preview) {
      display(preview, Boolean(preview.needsMount));
      preview.needsMount = false;
      position(url, preview, back);
      preview.main.querySelector("[data-github-activity]")?.dispatchEvent(new Event("talant:refresh-calendar"));
    } else {
      const main = document.getElementById("main").cloneNode(false);
      main.setAttribute("aria-busy", "true");
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      status.textContent = "Загрузка…";
      main.append(status);
      document.getElementById("main").replaceWith(main);
      const menu = document.querySelector('.menu-toggle[aria-expanded=true]');
      menu?.click();
      document.querySelectorAll("#site-nav a").forEach(link => {
        if (new URL(link.href).pathname === url.pathname) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
    }
    const startingActivity = preview?.activity;
    async function refresh() {
      const response = await fetch(url, {signal, credentials:"same-origin", cache:"no-store"});
      if (signal.aborted) return;
      const final = new URL(response.url);
      if (!response.ok || !workspaceURL(final)) {
        if (response.status >= 500) throw new Error("unavailable");
        purge();
        document.documentElement.style.visibility = "hidden";
        location.replace(final); return;
      }
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      if (signal.aborted) return;
      const view = read(doc, final);
      if (!view) { retire(); return; }
      const redirected = urlKey(final) !== key;
      if (redirected) history.replaceState({tnWorkspace:true}, "", final);
      const target = redirected ? final : url;
      if (preview && !redirected && (preview.dirty || preview.activity !== startingActivity ||
          preview.main.querySelector("[data-inline-open],form[aria-busy=true]") || document.querySelector("dialog[open]") ||
          preview.html === view.html)) {
        preview.received = Date.now();
        destroy(view);
      } else {
        await Promise.all([...view.css.map(src => load(src, "link")), ...view.scripts.map(src => load(src, "script"))]);
        if (signal.aborted) { destroy(view); return; }
        if (preview && !redirected && (preview.dirty || preview.activity !== startingActivity || document.querySelector("dialog[open]"))) {
          destroy(view); return;
        }
        if (preview) { view.top = scrollY; destroy(preview); }
        display(view, true);
        if (!preview || redirected) position(target, view, back);
        else window.scrollTo({top:view.top, behavior:"instant"});
      }
      for (const notice of doc.querySelectorAll("[data-tn-flash]")) {
        window.TalantNotifications.notify(notice.textContent.trim(), {type: notice.dataset.type || "info"});
      }
      state("");
    }
    refresh().catch(() => {
      if (ticket !== sequence || signal.aborted) return;
      if (!preview) {
        const main = document.getElementById("main");
        main.removeAttribute("aria-busy");
        const error = document.createElement("p");
        error.textContent = "Не удалось открыть раздел. Проверьте подключение.";
        const retry = document.createElement("button");
        retry.type = "button"; retry.className = "tn-btn"; retry.textContent = "Повторить";
        retry.onclick = () => schedule(url, {back:true});
        main.replaceChildren(error, retry);
      } else {
        window.TalantNotifications.notify("Не удалось обновить данные.", {type:"warning", id:"workspace-refresh",
          action:{label:"Повторить", onClick:() => schedule(url,{back:true})}});
      }
    });
    return true;
  }

  current = read(document, new URL(location.href));
  const api = {
    register(fn) {
      const src = document.currentScript.src;
      components.set(src, fn);
      if (current?.scripts.includes(src)) fn(current.main, current.life.signal);
    },
    visit: schedule,
    searchUpdated(url, doc) {
      if (!current || doc.body.dataset.workspace !== owner) { retire(); return; }
      const fresh = read(doc, url);
      if (!fresh) { retire(); return; }
      if (current.key !== fresh.key && current.searchPage) {
        remember({...current, main:current.searchPage.cloneNode(true), needsMount:true, dirty:false, top:scrollY,
          life:new AbortController()});
      }
      current.key = fresh.key;
      current.html = fresh.html;
      current.searchPage = fresh.searchPage;
      current.received = fresh.received;
      current.dirty = false;
      current.activity++;
      destroy(fresh);
    },
    invalidate() {
      purge();
      if (current) current.html = null;
    },
  };
  window.TalantWorkspace = api;
  document.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest("a[href]");
    if (!link || link.hasAttribute("download") || link.target && link.target !== "_self") return;
    const url = new URL(link.href);
    if ((url.pathname === location.pathname && url.search === location.search && url.hash) || !workspaceURL(url)) return;
    event.preventDefault();
    schedule(url);
  });
  for (const kind of ["input","change","focusin","pointerdown","click","keydown"]) document.addEventListener(kind, event => {
    if (!current || !current.main.contains(event.target)) return;
    current.activity++;
    if ((kind === "input" || kind === "change") &&
        !event.target.closest("[data-inline-open]")) current.dirty = true;
  }, true);
  document.addEventListener("talant:revert", () => { if (current) current.dirty = false; }, true);
  window.addEventListener("popstate", () => {
    const url = new URL(location.href);
    if (urlKey(url) === (current?.key || (pendingTarget && urlKey(pendingTarget))) && !history.state?.talantSearch) return;
    if (!schedule(url, {back:true})) location.reload();
  });
})();
