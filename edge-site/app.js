import '../static/entry-dialog.js';
import {sb,html,notify,deliverNavigationNotice,getRole,showPage,syncMediaSession,humanError,oauthCallbackPath,googleStartPath,authStorageKey} from './shared.js';
import {finishGoogle,startGoogle} from './oauth.js';
import {watchAccountChanges} from './private-navigation.js';
import {createWorkspace, isWorkspace} from './workspace.js';
import {renderAuth,logout} from './auth.js';
import {homeFor} from './auth-destination.js';
const initialPath=location.pathname.replace(/\/?$/, '/');
const links={
  university:[['Студенты','/students/catalog/'],['Компании','/jobs/companies/'],['Вакансии','/jobs/manage/'],['Навыки','/university/skills/']],
  company:[['Студенты','/students/catalog/'],['Мои вакансии','/jobs/manage/'],['Профиль компании','/jobs/company/']],
  student:[['Вакансии','/jobs/'],['Мой профиль','/students/profile/']],
  guest:[['О платформе','/#about-talant'],['Вакансии','/accounts/login/?next=jobs'],...(__TN_SIGNUP_OPEN__ ? [['Компаниям','/accounts/register/?role=company'],['Регистрация','/accounts/register/']] : [])]
};
// A per-tab hint paints menu labels during navigation. Only the fresh role RPC
// and each server endpoint decide which data a visitor may access.
const menuKey = 'tn-menu:' + __TN_URL__;
function rememberedMenu(userId) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(menuKey));
    if (saved?.user === userId && ['student', 'company', 'university'].includes(saved.role)) return saved.role;
  } catch { /* Unavailable storage just leaves the navigation neutral. */ }
  return null;
}
function rememberMenu(userId, role) {
  try {
    if (userId && role) sessionStorage.setItem(menuKey, JSON.stringify({user: userId, role}));
    else sessionStorage.removeItem(menuKey);
  } catch { /* The live menu still works. */ }
}
function menu(role) {
 const nav=document.getElementById('site-nav');
 nav.innerHTML=(links[role] || []).map(([label,href])=>'<a '+(href==='/accounts/register/'?'class="mobile-signup" ':'')+(location.pathname===href?'aria-current="page" ':'')+'href="'+href+'">'+label+'</a>').join('');
 document.documentElement.classList.toggle('tn-menu-empty', !nav.childElementCount);
}
function showHeader(session, hint) {
 document.documentElement.classList.toggle('tn-landing-page', !session && initialPath === '/');
 menu(session ? hint : 'guest');
 if(session){
   const area=document.querySelector('.header-actions');
   area.innerHTML='<a href="/accounts/nickname/" class="header-handle">Мой никнейм</a><button type="button" class="nav-login">Выйти</button>';
   area.querySelector('button').onclick=()=>logout().catch(e=>notify(humanError(e), {type:"error", id:"logout"}));
   const landing=document.querySelector('[data-guest-landing]');
   if (landing) landing.hidden=true;
 }
 document.documentElement.classList.remove('tn-nav-pending');
}
async function verifiedMenu(session, hint) {
 const role=await getRole();
 rememberMenu(session.user.id, role);
 if(role!==hint) menu(role);
 if(role){
   const handle=document.querySelector('.header-handle');
   void sb.rpc('tn_my_handle').then(({data})=>{
     if(typeof data==='string' && handle?.isConnected) handle.textContent='@'+data;
   },()=>{});
 }
 return role;
}
function source(){
 showPage('Справочник навыков','<article class="auth-card"><h1>Справочник навыков</h1><p>Talant использует английские названия навыков из классификации ESCO 1.2.0 Европейской комиссии. Русские названия и альтернативные написания добавляют сотрудники университета.</p><p><a href="https://esco.ec.europa.eu/en/use-esco/download">Исходные данные ESCO</a> · <a href="https://eur-lex.europa.eu/eli/dec/2011/833/oj">Условия использования</a></p></article>');
}
function screenFor(path) {
 if(path.startsWith('/jobs/')) return import('./jobs.js').then(module=>module.renderJobs);
 if(path.startsWith('/students/') || path.startsWith('/p/')) return import('./students.js').then(module=>module.renderStudents);
 if(path==='/university/skills/' || path==='/skills/manage/') return import('./skills.js').then(module=>module.renderSkills);
 return null;
}

function activeLink(path) {
 const inferred = (path === '/students/' || path.startsWith('/students/catalog/')) ? '/students/catalog/'
   : path.startsWith('/students/') ? '/students/profile/'
   : path === '/skills/manage/' ? '/university/skills/'
   : path.startsWith('/jobs/companies/') ? '/jobs/companies/'
   : path.startsWith('/jobs/company/') ? '/jobs/company/' : path;
 const nav = document.getElementById('site-nav');
 const links = [...nav.querySelectorAll('a')];
 const exact = links.find(link => link.pathname === inferred);
 const chosen = exact || (path.startsWith('/jobs/') && links.find(link => ['/jobs/manage/', '/jobs/'].includes(link.pathname)));
 for(const link of links) {
   if(link === chosen) link.setAttribute('aria-current','page');
   else link.removeAttribute('aria-current');
 }
}

async function run(){
 const path=initialPath;
 if(path!=='/') document.getElementById('main').innerHTML='<p role="status">Загрузка…</p>';
 if(path===googleStartPath) return startGoogle();
 if(path===oauthCallbackPath) return finishGoogle();
 // Fetch only the current work area's code, in parallel with the session check.
 const screen=screenFor(path);
 const {data:{session}, error}=await sb.auth.getSession();
 if(error) throw error;
 let workspace;
 watchAccountChanges(session, () => workspace?.stop());
 const hint=session ? rememberedMenu(session.user.id) : null;
 if(!session) rememberMenu(null,null);
 showHeader(session,hint);
 if(session && isWorkspace(new URL(location.href))) {
   let menuRole = hint;
   let boundSession=session;
   const user=session.user.id;
   function identityMatches(){
     try {
       const raw=localStorage.getItem(authStorageKey);
       if(raw) {
         const current=JSON.parse(raw);
         if(current?.user?.id!==user || (current.expires_at && current.expires_at <= Date.now()/1000)) return false;
       } else if(hadStorage) return false;
     } catch { /* A browser without persistent storage relies on the SDK session. */ }
     return boundSession?.user?.id===user;
   }
   let hadStorage=false;
   try {hadStorage=Boolean(localStorage.getItem(authStorageKey));} catch {}
   workspace=createWorkspace({
     verify: async () => {
       const {data,error}=await sb.auth.getSession();
       if(error) throw error;
       if(data.session?.user?.id!==user){workspace.stop();location.replace('/');return null;}
       boundSession=data.session;
       const [fresh]=await Promise.all([getRole(),syncMediaSession(data.session)]);
       return fresh;
     },
     role:null,
     identityMatches,
     roleChanged: fresh => {
       rememberMenu(user,fresh);
       if(fresh!==menuRole){menuRole=fresh;menu(fresh);activeLink(location.pathname);}
     },
     menuChanged:activeLink,
     report:(message,retry,type)=>notify(message,retry?
       {id:'workspace-refresh',type:'warning',action:{label:'Повторить',onClick:retry}}:{type:type||'success'}),
     render:async (path,access,current) => {
       const runScreen=await (path === initialPath ? screen : screenFor(path));
       if(!current.owns()) return;
       if(path.startsWith('/students/')) return runScreen(path,access,current);
       const fresh=await access;
       if(!current()) return;
       if(runScreen) return runScreen(path,fresh,current);
       if(path==='/skills/source/') return source();
       if(path==='/accounts/nickname/') return renderAuth(path,fresh,current);
       showPage('Страница не найдена','<h1>Страница не найдена</h1><a href="/">На главную</a>');
     },
   });
   function updateHandle(){
     const link=document.querySelector('.header-handle');
     void sb.rpc('tn_my_handle').then(({data})=>{
       if(typeof data==='string' && link?.isConnected && identityMatches()) link.textContent='@'+data;
     },()=>{});
   }
   updateHandle();
   document.addEventListener('talant:workspace-write',event=>{
     if(event.detail==='tn_set_handle' || event.detail==='tn_save_student') updateHandle();
   });
   sb.auth.onAuthStateChange((event,next)=>{
     if(!['SIGNED_IN','SIGNED_OUT','TOKEN_REFRESHED'].includes(event)) return;
     boundSession=next;
     if(next?.user?.id!==user){
       workspace.stop();
       document.documentElement.style.display='none';
       setTimeout(async()=>{try{await syncMediaSession(next);}finally{location.replace('/');}},0);
     } else setTimeout(()=>syncMediaSession(next).catch(()=>{}),0);
   });
   return workspace.start();
 }
 const role=session ? verifiedMenu(session,hint) : null;
 const access=session ? Promise.all([role,syncMediaSession(session)]).then(([verified])=>verified) : null;
 sb.auth.onAuthStateChange((event,next)=>{if(['TOKEN_REFRESHED','SIGNED_IN','SIGNED_OUT'].includes(event)) setTimeout(()=>syncMediaSession(next).catch(()=>{}),0);});
 if(screen){
   // A temporary failure to check the account must not replace the public board.
   if(path==='/jobs/'){
     const menuReady=Promise.resolve(access).catch(()=>{
       notify('Не удалось проверить аккаунт.', {id:'account-check',type:'warning',
         action:{label:'Повторить',onClick:()=>location.reload()}});
     });
     await Promise.all([screen.then(render=>render(path,null)),menuReady]);
     return;
   }
   // A profile fetch overlaps verification, but private content and files wait
   // for the server to confirm access.
   const page=screen.then(async render=>{
     if(path.startsWith('/students/') || path.startsWith('/p/')) return render(path,access);
     return render(path,await access);
   });
   await Promise.all([page,access]);
   return;
 }
 const verified=await access;
 if(path==='/' && session) {location.replace(verified==='student'?'/jobs/':homeFor(verified));return;}
 if(path==='/') return;
 if(path.startsWith('/accounts/')) return renderAuth(path,verified);
 if(path==='/skills/source/') return source();
 showPage('Страница не найдена','<h1>Страница не найдена</h1><a href="/">На главную</a>');
}
run().then(deliverNavigationNotice).catch(error=>{showPage('Не удалось открыть страницу','<section class="auth-card"><h1>Не удалось открыть страницу</h1><p>'+html(humanError(error))+'</p><button class="tn-btn" id="retry-page" type="button">Попробовать ещё раз</button></section>');document.getElementById('retry-page').onclick=()=>location.reload();});
