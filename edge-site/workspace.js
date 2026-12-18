// A retained main belongs to this document and its signed-in user only. Keeping
// the actual elements preserves the controls, handlers, draft and scroll position.
const maxViews = 12;
const maxAge = 5 * 60 * 1000;
const pathOf = url => url.pathname.replace(/\/?$/, '/');
const keyOf = url => pathOf(url) + url.search;
const isCatalog = path => /^\/students\/(?:catalog\/)?$/.test(path);
const isThirdParty = path => /^\/students\/catalog\/.+/.test(path) || /^\/jobs\/[a-f\d-]{36}\//i.test(path);
const isWorkspace = url => url.origin === location.origin && !url.username && !url.password &&
  (/^\/(?:students|jobs|university|skills)(?:\/|$)/.test(url.pathname) || pathOf(url) === '/accounts/nickname/');
const isInteractive = node => node?.closest('form, [contenteditable], [data-inline-editor], dialog, [data-profile-sections] button');
function affected(path, rpc) {
  if (['tn_save_student','tn_save_section_order','tn_set_handle','tn_save_entry','tn_delete_entry','tn_student_sharing','tn_update_profile_section','tn_import_resume','tn_import_resume_entry','tn_import_resume_bio'].includes(rpc)) {
    return path.startsWith('/students/') || path === '/accounts/nickname/';
  }
  if (['tn_save_job','tn_job_action','tn_review_employer','tn_save_employer','tn_patch_own_company','tn_update_company','tn_invite_representative','tn_cancel_company_invite'].includes(rpc)) {
    return path.startsWith('/jobs/') || (rpc === 'tn_review_employer' && isCatalog(path));
  }
  return true;
}

export function createWorkspace({render, verify, roleChanged, menuChanged, report, identityMatches, role}) {
  const cache = new Map();
  let active = null;
  let generation = 0;
  let stopped = false;
  const lifetime = new AbortController();
  const listen = (target, type, handler, options) => target.addEventListener(type, handler, {...options, signal: lifetime.signal});

  function expire(view) {
    delete view.main.dataset.tnRetained;
    view.main.dispatchEvent(new Event('talant:dispose-view'));
    document.dispatchEvent(new CustomEvent('talant:dispose-view', {detail: {root: view.main}}));
  }
  function clearCache(rpc) {
    for (const [key, view] of cache) {
      if (rpc && (!affected(view.path, rpc) || view.dirty)) continue;
      cache.delete(key);
      expire(view);
    }
  }
  function prune() {
    for (const [key, view] of cache) {
      if (cache.size <= maxViews && Date.now() - view.parkedAt < maxAge) continue;
      cache.delete(key);
      expire(view);
    }
  }
  function park(view) {
    if (!view) return;
    view.scroll = window.scrollY;
    if (view.main.querySelector('.pf-profile')) view.dirty = Boolean(view.main.querySelector('[data-inline-editor]'));
    else if (view.main.querySelector('[data-cancel],[data-revert]')) {
      view.dirty = Boolean(view.main.querySelector('[data-cancel]:not([hidden]),[data-revert]:not([hidden])'));
    }
    // Recheck membership before restoring employer data, even if the account role is unchanged.
    const companyPrivate = role === 'company' && view.path.startsWith('/jobs/') && view.path !== '/jobs/';
    const teamPage = /^\/jobs\/companies\/[^/]+\/team\/$/.test(view.path);
    if (!view.ready || view.discard || isThirdParty(view.path) || companyPrivate || teamPage || !role ||
        view.main.querySelector('form[aria-busy=true]') || document.querySelector('dialog[open]')) {
      expire(view);
      return;
    }
    // Catalog membership can be revoked independently of the account's role.
    // Keep the search controls usable; the authorized query repopulates the list.
    if (isCatalog(view.path)) {
      const rows = view.main.querySelector('[data-results]');
      if (rows) { rows.textContent = 'Загружаем студентов…'; rows.setAttribute('aria-busy','true'); }
    }
    view.main.dataset.tnRetained = '';
    if (view.main.isConnected) view.title = document.title;
    view.parkedAt = Date.now();
    if (cache.has(view.key)) expire(cache.get(view.key));
    cache.set(view.key, view);
    prune();
  }
  function newMain() {
    const main = document.getElementById('main').cloneNode(false);
    delete main.dataset.tnRetained;
    main.innerHTML = '<p role="status">Загрузка…</p>';
    return main;
  }
  function changeLocation(url, mode) {
    if (mode !== 'push' || url.href === location.href) return;
    history.replaceState({...history.state, tnScroll: scrollY}, '');
    history.pushState({}, '', url.href);
  }
  function position(view, url, restore, moveFocus) {
    let anchor;
    if (url.hash) {
      try { anchor = document.getElementById(decodeURIComponent(url.hash.slice(1))); } catch { /* An invalid fragment has no target. */ }
    }
    if (anchor && view.main.contains(anchor)) anchor.scrollIntoView();
    else window.scrollTo(0, restore);
    if (moveFocus) {
      const target = anchor?.matches('button,input,a[href],[tabindex]') ? anchor : view.main;
      target.focus({preventScroll: true});
    }
  }
  function errorView(view, error, retry) {
    view.main.innerHTML = '<section class="auth-card"><h1>Не удалось открыть раздел</h1><p></p><button class="tn-btn" type="button">Попробовать ещё раз</button></section>';
    view.main.querySelector('p').textContent = error;
    view.main.querySelector('button').onclick = retry;
    document.title = 'Не удалось открыть раздел · TALANT NARXOZ';
  }
  async function visit(url, {mode = 'push', message, type} = {}) {
    if (stopped || !identityMatches()) { stop(); location.assign(url.href); return; }
    const key = keyOf(url), path = pathOf(url);
    const ticket = ++generation;
    const owns = () => !stopped && generation === ticket;
    const previous = active;
    const initial = mode === 'initial';
    // Capture the outgoing coordinates before updating history or replacing main.
    const restore = mode === 'pop' ? history.state?.tnScroll : undefined;
    changeLocation(url, mode);
    if (!initial) {
      park(previous);
      window.dispatchEvent(new Event('talant:workspace-leave'));
    }
    prune();
    const hit = cache.get(key);
    cache.delete(key);
    const view = hit || {main: initial ? document.getElementById('main') : newMain(), title: '', dirty: false, ready: false, scroll: 0};
    view.path = path;
    view.key = key;
    view.discard = false;
    view.interactions = 0;
    active = view;
    // The university dashboard may include other employers' unpublished data.
    // Recheck its role before exposing even a previously visited dashboard.
    const gated = hit && role === 'university' && path.startsWith('/jobs/') && path !== '/jobs/';
    function mount() {
      const outgoing = document.getElementById('main');
      if (outgoing !== view.main) outgoing.replaceWith(view.main);
      delete view.main.dataset.tnRetained;
      if (hit) document.title = view.title;
      position(view, url, restore ?? view.scroll, true);
      if (hit) view.main.dispatchEvent(new Event('talant:workspace-restored'));
    }
    if (!initial) {
      if (!hit || gated) document.title = 'Загрузка · TALANT NARXOZ';
      if (gated) document.getElementById('main').replaceWith(newMain());
      else mount();
      document.querySelector('.menu-toggle[aria-expanded="true"]')?.click();
    }
    menuChanged(path);
    const isBoard = path === '/jobs/';
    const revision = view.interactions;
    const current = () => owns() && (!hit || (view.interactions === revision && !view.dirty && !document.querySelector('dialog[open]')));
    current.refresh = Boolean(hit);
    current.owns = owns;
    const retry = () => { if (owns()) void visit(new URL(location.href), {mode:'retry'}); };
    let authFailure = false;
    try {
      const verified = verify().then(next => {
        if (!owns()) return next;
        if (role && next !== role) {
          clearCache(); view.discard = true;
          roleChanged(next);
          stop(); location.reload();
        } else {
          role = next;
          roleChanged(next);
          if (gated) mount();
        }
        return next;
      });
      const access = verified.catch(error => {authFailure = true; throw error;});
      // Every write still goes to the server. A dirty editor keeps its local
      // values while the session is revalidated in the background.
      const page = (hit && view.dirty && !isCatalog(path) ? Promise.resolve() :
        render(path, isBoard ? null : access, current)).then(() => {
          if (owns()) view.ready = true;
        });
      if (isBoard) {
        await Promise.all([page, access.catch(() => {
          if (owns()) report('Не удалось проверить аккаунт.', retry);
        })]);
      } else {
        await Promise.all([page, access]);
      }
      if (!owns()) return;
      view.ready = true;
      if (!initial && !hit && view.interactions === 0) position(view, url, restore ?? 0, document.activeElement === document.body);
      if (message) report(message, null, type);
    } catch (error) {
      if (!owns()) return;
      const denied = ['42501','PGRST301','PGRST302','PGRST303'].includes(error?.code) || error?.status === 401 || error?.status === 403;
      if (denied) { clearCache(); view.discard = true; }
      if (hit && !denied && !isCatalog(path) && (!authFailure || !gated)) {
        report('Не удалось обновить раздел. Показаны ранее загруженные данные.', retry);
      } else {
        view.ready = false;
        if (!view.main.isConnected) document.getElementById('main').replaceWith(view.main);
        errorView(view, denied ? 'Доступ к разделу закрыт.' : 'Проверьте подключение и повторите попытку.', retry);
      }
    }
  }
  function navigate(href, message, type) {
    const url = new URL(href, location.href);
    if (stopped || !isWorkspace(url)) return false;
    if (message && active) active.discard = true;
    void visit(url, {message, type});
    return true;
  }
  function urlChanged() {
    if (!active) return;
    const url = new URL(location.href);
    active.path = pathOf(url); active.key = keyOf(url);
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    window.dispatchEvent(new Event('talant:workspace-leave'));
    lifetime.abort();
    clearCache();
    if (active) { expire(active); active.main.replaceChildren(); }
    delete window.TalantWorkspace;
  }
  listen(document, 'click', event => {
    const a = event.target.closest?.('a[href]');
    if (!a || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
        (a.target && a.target !== '_self') || a.hasAttribute('download') || a.relList.contains('external')) return;
    const url = new URL(a.href);
    if (url.origin === location.origin && url.pathname === '/' && !url.search && !url.hash && role && a.matches('.brand')) {
      url.pathname = {student:'/jobs/', company:'/jobs/company/', university:'/students/catalog/'}[role];
    }
    if (!isWorkspace(url) || (url.hash && keyOf(url) === active?.key && !a.matches('[data-soft-link]'))) return;
    event.preventDefault();
    navigate(url.href);
  });
  listen(window, 'popstate', () => {
    if (!isWorkspace(new URL(location.href))) {stop(); location.reload();return;}
    if (active?.key === keyOf(new URL(location.href)) && location.hash) return;
    void visit(new URL(location.href), {mode:'pop'});
  });
  // A document first opened on the public attribution page may later host
  // private sections. It needs the same BFCache boundary as a private entry.
  if (pathOf(new URL(location.href)) === '/skills/source/') {
    listen(window, 'pagehide', event => {
      if (event.persisted) document.documentElement.style.display = 'none';
    });
    listen(window, 'pageshow', event => {
      if (event.persisted) location.reload();
    });
  }
  function interact(event) {
    if (!active || !active.main.contains(event.target)) return;
    if (event.type === 'pointerdown' || event.type === 'keydown' || isInteractive(event.target)) active.interactions++;
    if (event.type === 'input' || event.type === 'change') {
      const form = event.target.closest('form');
      if (form && !form.matches('[role=search],.tj-search')) active.dirty = true;
    }

  }
  for (const event of ['input','change','pointerdown','keydown','click']) listen(document,event,interact,{capture:true});
  listen(document, 'talant:workspace-denied', () => clearCache());
  listen(document, 'talant:workspace-write', event => {
    clearCache(event.detail);
    if (active && affected(active.path, event.detail)) {
      active.discard = true;
      active.interactions++;
    }
  });
  history.scrollRestoration = 'manual';
  window.TalantWorkspace = {navigate, urlChanged};
  return {start: () => visit(new URL(location.href), {mode:'initial'}), stop, clearCache};
}

export {isWorkspace};
