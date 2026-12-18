import {getRole, oauthCallbackPath, sb, showPage} from './shared.js';

import {homeFor, jobsRequested, withJobs} from './auth-destination.js';

const jobsHintKey = 'tn-google-jobs-choice';
const companyHintKey = 'tn-google-company-choice';
const launchError = 'Не удалось открыть Google. Проверьте подключение и попробуйте ещё раз.';

async function googleSignInUrl(company) {
  if (!window.crypto?.subtle || !navigator.onLine) throw new Error(launchError);
  const {data, error} = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: {scopes: 'openid email profile', redirectTo: location.origin + oauthCallbackPath, skipBrowserRedirect: true}
  });
  if (error || !data?.url) throw error || new Error(launchError);
  // This is a form preference. Only tn_join can assign a role.
  try {
    if (company) sessionStorage.setItem(companyHintKey, 'company');
    else sessionStorage.removeItem(companyHintKey);
    if (jobsRequested()) sessionStorage.setItem(jobsHintKey, 'jobs');
    else sessionStorage.removeItem(jobsHintKey);
  } catch { /* The user can still choose a role on the onboarding form. */ }
  return data.url;
}

// Treat the Auth service as the source of truth, including after a provider is disabled.
export async function offerGoogle(form, {registration = false} = {}) {
  let settings;
  try {
    const response = await fetch(__TN_URL__ + '/auth/v1/settings', {
      headers: {apikey: __TN_KEY__}, cache: 'no-store', signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return;
    settings = await response.json();
  } catch { return; }
  if (settings.external?.google !== true || !form.isConnected || !window.crypto?.subtle) return;

  const section = document.createElement('div');
  section.className = 'social-login';
  const caption = registration ? 'Продолжить через Google' : 'Войти через Google';
  section.innerHTML = `<button class="tn-btn social-login__button" type="button">
      <img src="/static/assets/google-sign-in.png" width="20" height="20" alt=""><span>${caption}</span>
    </button>`;
  const divider = document.createElement('span');
  divider.className = 'social-login__divider';
  if (registration) {
    divider.textContent = 'или по почте';
    section.append(divider);
    form.before(section);
  } else {
    divider.textContent = 'или';
    section.prepend(divider);
    form.after(section);
  }
  const button = section.querySelector('button');
  const label = button.querySelector('span');
  const feedback = document.createElement('p');
  feedback.className = 'form-errors';
  feedback.setAttribute('role', 'alert');
  feedback.hidden = true;
  button.after(feedback);
  const reset = () => {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    label.textContent = caption;
  };
  window.addEventListener('pageshow', event => { if (event.persisted) reset(); });
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    label.textContent = 'Открываем Google…';
    feedback.hidden = true;
    const company = registration && form.elements.namedItem('role')?.value === 'company';
    try {
      location.assign(await googleSignInUrl(company));
    } catch {
      reset();
      feedback.hidden = false;
      feedback.textContent = launchError;
      button.focus({preventScroll: true});
    }
  });
}

export async function startGoogle() {
  try {
    const company = new URLSearchParams(location.search).get('role') === 'company';
    // A direct link should not restart automatically when the user goes back.
    location.replace(await googleSignInUrl(company));
  } catch {
    callbackMessage('Не удалось открыть Google', 'Проверьте подключение и повторите попытку или войдите по почте.', jobsRequested());
  }
}

function callbackMessage(title, message, jobs) {
  showPage(title, `<section class="auth-card"><h1>${title}</h1><p>${message}</p>
    <a href="${withJobs('/accounts/login/', jobs)}" class="tn-btn">Вернуться ко входу</a></section>`);
}

export async function finishGoogle() {
  let jobs = false;
  let companyChoice = false;
  try {
    companyChoice = sessionStorage.getItem(companyHintKey) === 'company';
    jobs = sessionStorage.getItem(jobsHintKey) === 'jobs';
    sessionStorage.removeItem(jobsHintKey);
    sessionStorage.removeItem(companyHintKey);
  } catch { /* Optional registration preference. */ }
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const field = name => url.searchParams.get(name) || fragment.get(name);
  const error = field('error_code') || field('error');
  const code = url.searchParams.get('code');
  // Only the SDK's successful exchange may complete this login, even with an old session.
  if (error || field('error_description') || !code) {
    history.replaceState(null, '', oauthCallbackPath);
    if (error === 'signup_disabled' || error === 'signups_not_allowed') {
      return callbackMessage('Регистрация пока закрыта', 'Выберите Google-аккаунт, почта которого уже зарегистрирована в Talant.', jobs);
    }
    if (error === 'access_denied' || error === 'provider_error' && /access_denied/.test(field('error_description') || '')) {
      return callbackMessage('Вход через Google отменён', 'Можно выбрать аккаунт ещё раз или войти по почте.', jobs);
    }
    return callbackMessage('Не удалось завершить вход', 'Начните вход через Google заново в этом браузере или войдите по почте.', jobs);
  }
  let exchanged;
  try {
    exchanged = await sb.auth.exchangeCodeForSession(code);
  } catch {
    return callbackMessage('Не удалось завершить вход', 'Проверьте подключение и начните вход через Google ещё раз.', jobs);
  } finally {
    history.replaceState(null, '', oauthCallbackPath);
  }
  if (exchanged.error || !exchanged.data?.session) {
    return callbackMessage('Ссылка для входа недействительна', 'Начните вход через Google ещё раз и завершите его в том же браузере.', jobs);
  }
  const role = await getRole();
  location.replace(homeFor(role, jobs, companyChoice));
}
