// Keep browser-native form controls alive across validation and transport errors.
(() => {
  const pending = new Map();
  const lastSearchInput = new WeakMap();
  const feedbackNodes = new WeakMap();
  const status = document.getElementById("action-status");

  function notify(form, name) {
    form.dispatchEvent(new CustomEvent("talant:" + name, {bubbles: true, detail: {form}}));
  }

  function feedback(form, text) {
    const logout = form.closest(".header-actions");
    if (logout || form.dataset.noticeId) {
      window.TalantNotifications.notify(logout ? "Не удалось выйти из аккаунта. Попробуйте ещё раз." : text, {
        id: form.dataset.noticeId || "logout",
        type: "error",
        restoreFocus: pending.get(form)?.button || form.querySelector("button"),
      });
      return;
    }
    let node = feedbackNodes.get(form);
    if (!node) {
      node = document.createElement("p");
      node.className = "request-error";
      node.setAttribute("role", "alert");
      node.tabIndex = -1;
      form.append(node);
      feedbackNodes.set(form, node);
    }
    node.textContent = text;
    node.hidden = false;
    node.focus();
  }

  function finish(form, request) {
    if (pending.get(form) !== request) return;
    pending.delete(form);
    form.removeAttribute("aria-busy");
    if (request.button) {
      request.button.removeAttribute("aria-busy");
      delete request.button.dataset.pendingLabel;
    }
    status.textContent = request.announcement || "";
    notify(form, "form-end");
  }

  function controls(field) {
    return [...field.querySelectorAll('input:not([hidden],[type="hidden"]),select:not([hidden]),textarea')];
  }

  function clearError(field) {
    const errors = field.querySelector(".form-errors");
    if (errors) {
      errors.hidden = true;
      errors.replaceChildren();
    }
    field.classList.remove("invalid");
    for (const input of controls(field)) {
      input.removeAttribute("aria-invalid");
      const id = input.dataset.formErrorId;
      if (!id) continue;
      const ids = (input.getAttribute("aria-describedby") || "").split(/\s+/).filter(part => part && part !== id);
      if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
      else input.removeAttribute("aria-describedby");
      delete input.dataset.formErrorId;
    }
  }

  function showError(field, messages) {
    let box = field.querySelector(".form-errors");
    if (!box) {
      box = document.createElement("div");
      box.className = "form-errors";
      box.setAttribute("role", "alert");
      field.append(box);
    }
    const inputs = controls(field);
    const id = (inputs[0]?.id || field.dataset.field) + "_error";
    const list = document.createElement("ul");
    list.className = "errorlist";
    list.id = id;
    for (const text of messages) {
      const item = document.createElement("li");
      item.textContent = text;
      list.append(item);
    }
    box.replaceChildren(list);
    box.hidden = false;
    field.classList.add("invalid");
    for (const input of inputs) {
      input.setAttribute("aria-invalid", "true");
      const ids = new Set((input.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean));
      ids.add(id);
      input.setAttribute("aria-describedby", [...ids].join(" "));
      input.dataset.formErrorId = id;
    }
    return inputs[0];
  }

  function validate(form) {
    let first;
    for (const field of form.querySelectorAll("[data-field]")) {
      // URL normalization, file validation and cross-field rules belong to Django.
      const input = controls(field).find(control => control.willValidate && (
        control.validity.valueMissing || (control.type === "email" && control.validity.typeMismatch)
      ));
      if (!input) continue;
      const message = input.validity.valueMissing
        ? (input.matches("select,[type=radio]") ? "Выберите один из вариантов." : "Заполните это поле.")
        : "Введите адрес электронной почты, например имя@домен.kz.";
      showError(field, [message]);
      first ||= input;
    }
    if (first) {
      notify(form, "form-errors");
      first.focus();
    }
    return !first;
  }

  function applyValidation(form, incoming) {
    const fields = [...form.querySelectorAll("[data-field]")];
    let first;
    let invalid = false;
    for (const field of fields) {
      clearError(field);
      const source = incoming.querySelector('[data-field="' + CSS.escape(field.dataset.field) + '"] .form-errors');
      if (!source?.textContent.trim()) continue;
      const items = [...source.querySelectorAll("li")].map(node => node.textContent.trim());
      const control = showError(field, items.length ? items : [source.textContent.trim()]);
      first ||= control;
      invalid = true;
    }
    const summary = form.querySelector("[data-form-errors]");
    const formErrors = incoming.querySelector("[data-form-errors]")?.textContent.trim();
    if (summary) {
      summary.hidden = !formErrors;
      summary.textContent = formErrors || "";
      if (formErrors) {
        summary.classList.add("general-error");
        first ||= summary;
        invalid = true;
      }
    }
    if (!invalid) return false;
    notify(form, "form-errors");
    first?.focus();
    return true;
  }

  function updateSearch(form, page, url, button) {
    if (document.body.dataset.workspace && page.body.dataset.workspace !== document.body.dataset.workspace) {
      location.replace(url);
      return;
    }
    const regions = [...document.querySelectorAll("[data-search-part]")];
    const replacements = regions.map(region =>
      page.querySelector('[data-search-part="' + CSS.escape(region.dataset.searchPart) + '"]')
    );
    if (!regions.length || replacements.some(node => !node)) {
      location.assign(url);
      return;
    }
    const active = document.activeElement;
    const activeRegion = regions.find(region => region.contains(active));
    const linkLabel = activeRegion && active.matches("a") ? active.textContent.trim() : "";
    window.TalantWorkspace?.searchUpdated(url, page);
    regions.forEach((node, index) => node.replaceChildren(...replacements[index].childNodes));
    if (url.href !== location.href) {
      history.replaceState({...history.state, talantSearch: true}, "");
      history.pushState({talantSearch: true}, "", url);
    }
    notify(form, "search-updated");
    if (url.hash) {
      const target = document.getElementById(url.hash.slice(1));
      if (target && target.getBoundingClientRect().top >= innerHeight) target.scrollIntoView({block: "start"});
    }
    if (linkLabel) {
      const replacement = [...activeRegion.querySelectorAll("a")].find(link => link.textContent.trim() === linkLabel);
      if (replacement) {
        replacement.focus({preventScroll: true});
        return;
      }
    }
    const field = lastSearchInput.get(form) || [...form.elements].find(el => el.type === "search");
    if (field && (document.activeElement === button || document.activeElement === document.body)) {
      field.focus({preventScroll: true});
    }
  }

  document.addEventListener("focusin", event => {
    if (event.target.type === "search" && event.target.form) lastSearchInput.set(event.target.form, event.target);
  });

  function onEdit(event) {
    const field = event.target.closest("[data-field]");
    if (field?.classList.contains("invalid")) clearError(field);
    const form = event.target.form;
    if (!form) return;
    const request = pending.get(form);
    if (request?.search) request.controller.abort();
  }
  document.addEventListener("input", onEdit, true);
  document.addEventListener("change", onEdit, true);

  document.addEventListener("submit", async event => {
    const form = event.target;
    if (event.defaultPrevented || !(form instanceof HTMLFormElement) || form.target === "_blank") return;
    const button = event.submitter;
    const url = new URL(button?.getAttribute("formaction") || form.getAttribute("action") || location.href, document.baseURI);
    const search = form.method === "get";
    if (url.origin !== location.origin || (search && !form.hasAttribute("data-network-form"))) return;
    event.preventDefault();
    const previous = pending.get(form);
    if (previous) {
      if (!search) return;
      previous.controller.abort();
      finish(form, previous);
    }
    const box = feedbackNodes.get(form);
    if (box) box.hidden = true;
    if (!search && !validate(form)) return;
    const data = new FormData(form, button || undefined);
    const options = {headers: {"X-Talant-Form": "1"}, credentials: "same-origin"};
    if (search) url.search = new URLSearchParams(data).toString();
    else {
      options.method = "POST";
      options.body = form.enctype === "multipart/form-data" ? data : new URLSearchParams(data);
    }
    const request = {button, search, controller: new AbortController()};
    pending.set(form, request);
    options.signal = request.controller.signal;
    form.setAttribute("aria-busy", "true");
    const label = search ? "Ищем…" : "Отправляем…";
    if (button) {
      button.dataset.pendingLabel = button.offsetWidth >= 124 || search ? label : "•••";
      button.setAttribute("aria-busy", "true");
    }
    status.textContent = label;
    notify(form, "form-start");
    let navigating = false;
    try {
      const response = await fetch(url, options);
      const redirect = response.headers.get("X-Talant-Location") || (response.redirected && response.url);
      if (!form.isConnected) {
        if (!search && response.ok) window.TalantWorkspace?.invalidate();
        return;
      }
      if (redirect) {
        const target = new URL(redirect, url);
        if (target.origin !== location.origin) throw new Error("Unexpected redirect");
        navigating = true;
        if (["/accounts/login/", "/accounts/logout/"].includes(url.pathname)) {
          window.dispatchEvent(new Event("talant:session-changed"));
        } else if (window.TalantWorkspace?.visit(target, {afterWrite: !search})) {
          return;
        }
        location.assign(target);
        return;
      }
      if (response.status >= 500) {
        feedback(form, form.dataset.noticeId
          ? "Сервер временно недоступен. Попробуйте ещё раз."
          : "Сервер временно недоступен. Введённые данные остались в форме. Повторите отправку.");
        return;
      }
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      if (request.controller.signal.aborted || !form.isConnected) return;
      const notice = page.querySelector("[data-account-notice]");
      if (!response.ok) {
        if (!notice || response.status === 429 || response.status === 403) {
          feedback(form, notice?.querySelector("p")?.textContent ||
            (response.status === 403 ? "Доступ ограничен. Проверьте, под какой учётной записью вы вошли." :
              "Действие недоступно. Обновите страницу и проверьте данные."));
          return;
        }
      }
      if (search && response.ok) {
        updateSearch(form, page, url, button);
        const summary = document.querySelector("[data-search-summary]");
        if (summary) request.announcement = [
          summary.getAttribute("aria-label"), summary.textContent.trim()
        ].filter(Boolean).join(" ");
      } else if (notice) {
        document.getElementById("main").replaceChildren(notice);
        document.title = page.title;
        const heading = notice.querySelector("h1");
        heading.tabIndex = -1;
        heading.focus();
      } else {
        const index = [...document.forms].indexOf(form);
        const incoming = page.forms[index];
        if (!incoming || !applyValidation(form, incoming)) {
          const message = incoming?.querySelector('[role="alert"]:not([hidden]),.errorlist')?.textContent.trim();
          feedback(form, message || "Проверьте введённые данные и повторите отправку.");
        }
      }
    } catch (error) {
      if (error.name !== "AbortError") {
        const message = "Не удалось получить ответ. Проверьте подключение и повторите отправку.";
        feedback(form, form.dataset.noticeId ? message : message + " Введённые данные сохранены в этой форме.");
      }
    } finally {
      if (!navigating) finish(form, request);
    }
  });

  window.addEventListener("popstate", event => {
    if (!window.TalantWorkspace && event.state?.talantSearch) location.reload();
  });
  window.addEventListener("pageshow", () => {
    for (const [form, request] of pending) finish(form, request);
  });
})();
