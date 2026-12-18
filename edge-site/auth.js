import {sb,html,navigate,showPage,fieldError,busy,getRole,syncMediaSession,signUpWithEmail} from './shared.js';
import {offerGoogle} from './oauth.js';

import {homeFor, jobsRequested, withJobs} from './auth-destination.js';
function field(name,label,type='text',extra=''){
  const autocomplete={email:'email',password:'current-password',new_password:'new-password',repeat:'new-password',handle:'nickname'}[name]||'off';
  return '<div class="form-field"><label for="a-'+name+'">'+label+'</label><input class="tn-input" id="a-'+name+'" name="'+name+'" type="'+type+'" required autocomplete="'+autocomplete+'" '+extra+'></div>';
}
const emailField=()=>field('email','Электронная почта','email','maxlength="254"');
function roleField(preferredRole=new URLSearchParams(location.search).get('role')){
 const company=preferredRole==='company';
 return '<fieldset class="form-field"><legend>Тип аккаунта</legend><div id="id_role"><label><input type="radio" name="role" value="student" '+(!company?'checked':'')+'> Студент</label><label><input type="radio" name="role" value="company" '+(company?'checked':'')+'> Компания</label></div></fieldset>';
}
function card(title,description,fields,submit,extras='',callback) {
  showPage(title,'<section class="auth-card"><h1>'+title+'</h1>'+(description?'<p>'+description+'</p>':'')+'<form><div data-form-feedback aria-live="polite"></div>'+fields+'<button class="tn-btn primary" type="submit">'+submit+'</button></form>'+extras+'</section>');
  const form=document.querySelector('main form');
  document.dispatchEvent(new Event("talant:form-rendered"));
  form.addEventListener('submit',ev=>{ev.preventDefault();void busy(form,()=>callback(form,new FormData(form)));});
  return form;
}
function result(title,body,jobs=false){
 showPage(title,'<section class="auth-card"><h1>'+html(title)+'</h1><p>'+html(body)+'</p><a href="'+withJobs('/accounts/login/',jobs)+'" class="tn-btn">Перейти ко входу</a> <a href="'+withJobs('/accounts/resend/',jobs)+'">Запросить письмо ещё раз</a></section>');
}
function requireSuccess(response){if(response.error) throw response.error;return response.data;}
function signupDomain(email,role){
  return role!=='student' || /^[^@\s]+@narxoz\.kz$/i.test(email);
}
function passwords(form,data) {
  if((data.get('new_password')||'').length<10){fieldError(form,'Используйте не менее 10 символов.','new_password');return false;}
  if(data.get('new_password')!==data.get('repeat')){fieldError(form,'Введите тот же пароль ещё раз.','repeat');return false;}
  return true;
}
export async function renderAuth(path, role, current=()=>true) {
 const jobs=jobsRequested();
 const loginUrl=withJobs('/accounts/login/',jobs);
 const redirectTo=location.origin+'/accounts/callback/';
 if(path==='/accounts/register/' && !__TN_SIGNUP_OPEN__){
   showPage('Регистрация','<section class="auth-card"><h1>Регистрация пока закрыта</h1><p>Если у вас уже есть аккаунт, войдите, чтобы посмотреть вакансии и стажировки партнёров Нархоза.</p><a href="/accounts/login/?next=jobs" class="tn-btn">Войти и посмотреть вакансии</a></section>');
   return;
 }
 if(['/accounts/password/','/accounts/resend/'].includes(path) && !__TN_MAIL_READY__){
   showPage('Отправка писем','<section class="auth-card"><h1>Отправка писем пока недоступна</h1><p>Подключаем почту для подтверждения аккаунтов и восстановления пароля.</p><a href="'+loginUrl+'">Вернуться ко входу</a></section>');
   return;
 }
 if(path==='/accounts/register/') {
   const form=card('Регистрация','Создайте аккаунт студента или представителя компании.',roleField()+emailField()+field('new_password','Пароль','password','minlength="10"')+field('repeat','Повторите пароль','password'),'Создать аккаунт','<p>Уже есть аккаунт? <a href="'+loginUrl+'">Войти</a></p>',async(form,data)=>{
     const email=data.get('email').trim().toLowerCase(), role=data.get('role');
     if(!signupDomain(email,role)) return fieldError(form,'Используйте университетскую почту с точным доменом @narxoz.kz.','email');
     if(!passwords(form,data)) return;
     const registered=requireSuccess(await signUpWithEmail({email,password:data.get('new_password'),options:{data:{talant_app:'talant',talant_role:role,...(jobs ? {talant_after_confirmation:'jobs'} : {})},emailRedirectTo:redirectTo}}));
     if(registered.session) return navigate(homeFor(await getRole(),jobs));
     result('Проверьте почту','Если регистрация доступна, письмо со ссылкой для подтверждения придёт на '+email+'.',jobs);
   });
   void offerGoogle(form, {registration: true});
 } else if(path==='/accounts/login/') {
   const signupLink = '<a href="'+withJobs('/accounts/register/',jobs)+'">Создать аккаунт</a>';
   const description = jobs ? 'Войдите, чтобы посмотреть вакансии и стажировки.' : 'Войдите с подтверждённой почтой.';
   const signup = __TN_SIGNUP_OPEN__ ? '<p>'+signupLink+'</p>' : '<p>Регистрация новых аккаунтов пока закрыта.</p>';
   const form = card('Вход в Talant',description,emailField()+field('password','Пароль','password'),'Войти',(__TN_MAIL_READY__ ? '<p><a href="'+withJobs('/accounts/password/',jobs)+'">Забыли пароль?</a> · <a href="'+withJobs('/accounts/resend/',jobs)+'">Подтвердить почту</a></p>' : '') + (jobs && __TN_SIGNUP_OPEN__ ? '' : signup),async(_,data)=>{
     requireSuccess(await sb.auth.signInWithPassword({email:data.get('email').trim(),password:data.get('password')}));
     navigate(homeFor(await getRole(),jobs));
   });
   if (jobs && __TN_SIGNUP_OPEN__) form.insertAdjacentHTML('beforebegin','<p>Впервые в Talant? '+signupLink+'</p>');
   void offerGoogle(form);
 } else if(path==='/accounts/resend/' || path==='/accounts/password/') {
   const reset=path==='/accounts/password/';
   card(reset?'Восстановление пароля':'Подтверждение почты','Укажите адрес, который использовали при регистрации.',emailField(),'Отправить ссылку','<p><a href="'+loginUrl+'">Вернуться ко входу</a></p>',async(_,data)=>{
     const email=data.get('email').trim();
     requireSuccess(reset?await sb.auth.resetPasswordForEmail(email,{redirectTo:location.origin+'/accounts/recovery/'}):await sb.auth.resend({type:'signup',email,options:{emailRedirectTo:redirectTo}}));
     result('Проверьте почту','Если адрес зарегистрирован, на него придёт письмо со ссылкой.',jobs);
   });
 } else if(path==='/accounts/callback/'||path==='/accounts/recovery/') {
   const params=new URLSearchParams(location.search);
   if(params.has('token_hash')){
     const type=path==='/accounts/recovery/'?'recovery':'email';
     const verified=await sb.auth.verifyOtp({type,token_hash:params.get('token_hash')});
     if(verified.error) return result('Ссылка недействительна','Срок ссылки истёк или она уже использована.');
     history.replaceState(null,'',path);
   }
   const {data:{session}}=await sb.auth.getSession();
   if(!session) return result('Ссылка недействительна','Запросите новую ссылку подтверждения или восстановления.');
   if(path==='/accounts/callback/') {
     // The confirmation link can open on a different device; keep its exact allowlisted callback.
     return navigate(homeFor(await getRole(),session.user.user_metadata?.talant_after_confirmation==='jobs'));
   }
   card('Новый пароль','Введите новый пароль и повторите его.',field('new_password','Новый пароль','password','minlength="10"')+field('repeat','Повторите пароль','password'),'Сохранить пароль','',async(form,data)=>{
     if(!passwords(form,data)) return;
     requireSuccess(await sb.auth.updateUser({password:data.get('new_password')}));
     result('Пароль изменён','Вы можете войти в Talant с новым паролем.');
   });
 } else if(path==='/accounts/join/') {
   const {data:{session}}=await sb.auth.getSession();if(!session) return navigate(loginUrl);
   const preferredRole = signupDomain(session.user.email,'student') ? new URLSearchParams(location.search).get('role') : 'company';
   card('Начать работу в Talant','Выберите, как будете пользоваться платформой.',roleField(preferredRole),'Продолжить','',async(form,data)=>{
     const role=data.get('role');if(!signupDomain(session.user.email,role)) return fieldError(form,'Для студента нужна почта @narxoz.kz.');
     requireSuccess(await sb.rpc('tn_join',{p_role:role}));navigate(homeFor(await getRole(),jobs));
   });
 } else if(path==='/accounts/nickname/') {
   if(!role) return navigate('/accounts/login/');
   const handle=requireSuccess(await sb.rpc('tn_my_handle'));
   if(!current()) return;
   card('Мой никнейм','По этому имени вас можно узнать в Talant.',field('handle','Никнейм','text','value="'+html(handle||'')+'"'),'Сохранить','',async(form,data)=>{
     requireSuccess(await sb.rpc('tn_set_handle',{p_handle:data.get('handle').trim().replace(/^@/,'')}));
     if(form.isConnected) navigate(homeFor(role), 'Никнейм сохранён.');
   });
 } else {showPage('Страница не найдена','<h1>Страница не найдена</h1><a href="/">На главную</a>');}
}
export async function logout() {
 const workspaceHandlesLogout = Boolean(window.TalantWorkspace);
 const {error}=await sb.auth.signOut({scope:'local'});if(error) throw error;
 // The workspace's SIGNED_OUT handler already retires its views, clears the
 // media session and returns to the landing page. Do that only once.
 if(workspaceHandlesLogout) return;
 await syncMediaSession(null);navigate('/');
}
