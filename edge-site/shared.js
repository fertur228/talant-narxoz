import {AuthClient, createClient} from '@supabase/supabase-js';
export const oauthCallbackPath = '/accounts/oauth/callback/';
export const googleStartPath = '/accounts/oauth/google/';
export const authStorageKey = 'tn-careers-auth';
const authPath = location.pathname.replace(/\/?$/, '/');
const socialFlow = ['/accounts/login/', '/accounts/register/', googleStartPath, oauthCallbackPath].includes(authPath);
const mutations = new Set([
  'tn_add_skill','tn_delete_entry','tn_edit_skill','tn_job_action','tn_join','tn_merge_skills',
  'tn_invite_representative','tn_cancel_company_invite','tn_accept_company_invite','tn_remove_representative','tn_update_company',
  'tn_review_employer','tn_save_employer','tn_patch_own_company','tn_save_entry','tn_save_job','tn_save_section_order',
  'tn_save_student','tn_set_handle','tn_student_sharing','tn_update_profile_section','tn_import_resume','tn_import_resume_entry','tn_import_resume_bio',
]);
const apiOrigin = new URL(__TN_URL__).origin;
async function backendFetch(input, init) {
  const response = await fetch(input, {...init, cache:'no-store'});
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  if (url.origin === apiOrigin && url.pathname.startsWith('/rest/v1/rpc/')) {
    const rpc = url.pathname.split('/').pop();
    if (response.ok && mutations.has(rpc)) {
      document.dispatchEvent(new CustomEvent('talant:workspace-write',{detail:rpc}));
    } else if (response.status === 401 || response.status === 403) {
      document.dispatchEvent(new Event('talant:workspace-denied'));
    }
  }
  return response;
}
export const sb = createClient(__TN_URL__, __TN_KEY__, {
  global: {fetch: backendFetch},
  auth: {storageKey: authStorageKey, flowType: socialFlow ? 'pkce' : 'implicit', detectSessionInUrl: !socialFlow}
});

let emailSignup;
export async function signUpWithEmail(credentials) {
  // The SDK sets flowType per client. Keep confirmation emails usable on another
  // device without sharing the Google verifier or maintaining a second login session.
  emailSignup ??= new AuthClient({
    url: __TN_URL__ + '/auth/v1',
    headers: {apikey: __TN_KEY__},
    storageKey: 'tn-email-signup',
    flowType: 'implicit',
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    skipAutoInitialize: true
  });
  const result = await emailSignup.signUp(credentials);
  if (result.data.session) return sb.auth.setSession(result.data.session);
  return result;
}
export {skillPicker} from './skills.js';
export function html(value) {
  return String(value??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
}
const navigationNoticeKey = 'tn-navigation-notice';
function takeNavigationNotice() {
  try {
    const saved = sessionStorage.getItem(navigationNoticeKey);
    if (!saved) return null;
    sessionStorage.removeItem(navigationNoticeKey);
    const notice = JSON.parse(saved);
    if (notice?.destination === location.pathname + location.search && typeof notice.message === 'string') return notice;
  } catch { /* Navigation feedback is optional if storage is unavailable. */ }
  return null;
}

let arrivalNotice = takeNavigationNotice();
export function navigate(path, message, type = 'success') {
  if(window.TalantWorkspace?.navigate(path,message,type)) return;
  if (message) {
    const destination = new URL(path, location.href);
    if (destination.origin === location.origin) {
      try {
        sessionStorage.setItem(navigationNoticeKey, JSON.stringify({
          destination: destination.pathname + destination.search, message, type
        }));
      } catch { /* Storage can be disabled. The navigation still works. */ }
    }
  }
  location.assign(path);
}

export function deliverNavigationNotice() {
  if (!arrivalNotice) return;
  const {message, type} = arrivalNotice;
  arrivalNotice = null;
  notify(message, {type});
}
export function showPage(title,markup) {
  document.title=title+' · TALANT NARXOZ';
  const main=document.getElementById('main');
  main.innerHTML=markup;
}
export function notify(text, options) {
  return window.TalantNotifications.notify(text, options);
}
export async function getRole() {
  const {data,error}=await sb.rpc('tn_role');
  if(error) throw error;
  return data;
}
const knownErrors={
  invalid_credentials:'Проверьте почту и пароль.',
  email_not_confirmed:'Подтвердите почту по ссылке из письма. Можно запросить письмо ещё раз.',
  email_address_not_authorized:'Почтовая служба пока не принимает внешние адреса. Попробуйте позже.',
  over_email_send_rate_limit:'Достигнут лимит писем. Попробуйте позже.',
  over_request_rate_limit:'Слишком много попыток. Попробуйте позже.',
  weak_password:'Используйте более длинный пароль, который сложно угадать.',
  same_password:'Новый пароль должен отличаться от текущего.',
  otp_expired:'Срок ссылки истёк или она уже использована. Запросите новую.',
  user_already_exists:'Этот адрес уже зарегистрирован. Войдите или восстановите пароль.'
};
export function humanError(error) {
  const msg=error?.message || (typeof error==='string'?error:'');
  if(knownErrors[error?.code]) return knownErrors[error.code];
  if(/[А-Яа-яЁё]/.test(msg)) return msg;
  if(error?.code==='23505') return 'Такое значение уже занято. Выберите другое.';
  if(error?.code==='42501') return 'Для этого действия недостаточно прав.';
  return 'Не удалось выполнить действие. Проверьте подключение и попробуйте ещё раз.';
}
export function fieldError(form,error, name='') {
  const control=name && form.elements?.namedItem(name);
  let box=form.querySelector('[data-form-feedback]');
  if(control && control.closest) {
    const group=control.closest('.form-field')||control.parentElement;
    box=group.querySelector('[data-error]')||document.createElement('p');
    box.dataset.error='';box.id='error-'+name;group.append(box);
    control.setAttribute('aria-invalid','true');control.setAttribute('aria-describedby',box.id);control.focus();
    control.addEventListener('input',()=>{control.removeAttribute('aria-invalid');control.removeAttribute('aria-describedby');box.remove();},{once:true});
  } else if(!box) {
    box=document.createElement('p');box.dataset.formFeedback='';form.prepend(box);
  }
  box.className='form-errors';box.setAttribute('role','alert');box.hidden=false;box.textContent=humanError(error);
}
export async function busy(form,fn) {
  if(form.getAttribute('aria-busy')==='true') return;
  const actions=[...form.querySelectorAll('button[type=submit],input[type=submit]')].filter(b=>!b.disabled);
  actions.forEach(b=>b.disabled=true);form.setAttribute('aria-busy','true');
  form.querySelector('[data-form-feedback]')?.replaceChildren();
  try {return await fn();} catch(error){fieldError(form,error);}
  finally {form.removeAttribute('aria-busy');actions.forEach(b=>b.disabled=false);}
}
let syncedToken;
let pending;
export async function syncMediaSession(session) {
  const token=session?.access_token||'';
  if(token===syncedToken) return;
  if(pending) await pending;
  if(token===syncedToken) return;
  pending=fetch('/api/session',{method:'POST',headers:token?{Authorization:'Bearer '+token}:{},credentials:'same-origin'}).then(res=>{
    if(res.ok) syncedToken=token;
  }).finally(()=>{pending=null;});
  await pending;
}
export function fileUrl(id,shareToken='') {
  return '/api/files/'+encodeURIComponent(id)+(shareToken?'?share='+encodeURIComponent(shareToken):'');
}
export async function uploadFile(file,kind) {
  if(file.size>10485760) throw new Error('Размер файла должен быть не больше 10 МБ.');
  const {data:{session}}=await sb.auth.getSession();
  if(!session) throw new Error('Войдите в аккаунт для загрузки файла.');
  const query=new URLSearchParams({kind,name:file.name});
  const r=await fetch('/api/files?'+query,{method:'POST',headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/octet-stream'},body:file});
  const info=await r.json();
  if(!r.ok) throw new Error(info.error || 'Не удалось загрузить файл.');
  return info.id;
}
