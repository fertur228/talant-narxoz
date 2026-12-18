const navigation = document.getElementById("site-nav");
const menu = document.querySelector(".menu-toggle");
const actions = document.querySelector(".header-actions");
const mobile = window.matchMedia("(max-width: 767px)");

function setMenuOpen(open) {
  menu.setAttribute("aria-expanded", String(open));
  navigation.hidden = mobile.matches && !open;
}

function arrangeHeader() {
  const wasInside = navigation.contains(document.activeElement);
  menu.hidden = !mobile.matches;
  if (mobile.matches) {
    menu.after(navigation);
  } else {
    actions.before(navigation);
  }
  setMenuOpen(false);
  if (mobile.matches && wasInside) menu.focus();
}

if (menu && navigation && actions) {
  arrangeHeader();
  mobile.addEventListener("change", arrangeHeader);
  menu.addEventListener("click", () => setMenuOpen(menu.getAttribute("aria-expanded") !== "true"));
  navigation.addEventListener("click", event => {
    if (menu.getAttribute("aria-expanded") !== "true" || !document.documentElement.classList.contains("tn-landing-page")) return;
    const link = event.target.closest("a[href]");
    if (link?.hash && link.origin === location.origin && link.pathname === location.pathname
        && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      setMenuOpen(false);
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
      setMenuOpen(false);
      menu.focus();
    }
  });
  document.addEventListener("click", event => {
    if (menu.getAttribute("aria-expanded") !== "true") return;
    if (menu.contains(event.target) || navigation.contains(event.target)) return;
    const returnFocus = document.activeElement === document.body || navigation.contains(document.activeElement);
    setMenuOpen(false);
    if (returnFocus) menu.focus({preventScroll: true});
  });
}

const fieldError = document.querySelector(".invalid [aria-invalid=true]:not([hidden])");
if (fieldError) fieldError.focus();
else document.querySelector(".form-errors[tabindex]:not([hidden])")?.focus();

// Keep a registration typo from forcing a round trip and clearing the password.
const registration = document.querySelector("form[data-registration]");
if (registration) {
  const email = registration.elements.email;
  const feedback = document.createElement("p");
  feedback.id = "email-domain-error";
  feedback.className = "form-errors";
  feedback.hidden = true;
  email.parentElement.append(feedback);
  function clearDomainError() {
    if (feedback.hidden) return;
    feedback.hidden = true;
    email.removeAttribute("aria-invalid");
    const ids = (email.getAttribute("aria-describedby") || "").split(/\s+/).filter(id => id !== feedback.id && id);
    if (ids.length) email.setAttribute("aria-describedby", ids.join(" "));
    else email.removeAttribute("aria-describedby");
  }
  email.addEventListener("input", clearDomainError);
  registration.addEventListener("change", event => {
    if (event.target.name !== "role") return;
    clearDomainError();
    const hint = document.getElementById(email.id + "_helptext");
    if (hint) hint.textContent = event.target.value === "company"
      ? "Укажите рабочую почту компании."
      : "Используйте университетскую почту @narxoz.kz.";
  });
  registration.addEventListener("submit", event => {
    const value = email.value.trim().toLowerCase();
    if (registration.elements.role.value !== "student" || !value || value.endsWith("@narxoz.kz")) return;
    event.preventDefault();
    clearDomainError();
    feedback.textContent = "Для регистрации студента нужен адрес с доменом @narxoz.kz.";
    feedback.hidden = false;
    email.setAttribute("aria-invalid", "true");
    email.setAttribute("aria-describedby", ((email.getAttribute("aria-describedby") || "") + " " + feedback.id).trim());
    email.focus();
  });
}

function enhancePasswordFields() {
  for (const input of document.querySelectorAll('.auth-card input[type="password"]')) {
    if (input.closest(".password-control")) continue;
    const wrapper = document.createElement("div");
    wrapper.className = "password-control";
    input.before(wrapper);
    wrapper.append(input);
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-controls", input.id);
    const suffix = document.createElement("span");
    suffix.className = "visually-hidden";
    suffix.textContent = " пароль";
    button.append("Показать", suffix);
    button.addEventListener("click", () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      button.firstChild.textContent = show ? "Скрыть" : "Показать";
    });
    wrapper.append(button);
  }
}
document.addEventListener("talant:form-rendered", enhancePasswordFields);
enhancePasswordFields();

// A history entry can restore the rendered DOM without making an HTTP request.
// Hide its private content before freezing, including on shared portfolio links.
const accessCheckedPage = /^\/(?:p|students|jobs|university|skills)(?:\/|$)/.test(location.pathname) ||
  /^\/accounts\/nickname\/?$/.test(location.pathname) ||
  (location.pathname === "/" && document.querySelector(".header-handle"));
if (accessCheckedPage && !window.TalantWorkspace?.visit && !/^\/skills\/source\/?$/.test(location.pathname)) {
  addEventListener("pagehide", event => {
    if (event.persisted) document.documentElement.style.display = "none";
  });
  addEventListener("pageshow", event => {
    if (!event.persisted) return;
    document.documentElement.style.display = "none";
    // The Edge profile editor can keep a draft after checking its owner online.
    if (document.dispatchEvent(new Event("talant:restore-private-page", {cancelable: true}))) location.reload();
  });
}
