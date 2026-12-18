const privateHeaders={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};
function json(value,status=200,extra={}) { return Response.json(value,{status,headers:{...privateHeaders,...extra}}); }
function cookieName(url){return url.protocol==='https:'?'__Host-tn-media':'tn-media-dev';}
function mediaCookie(request,url) {
  const prefix=cookieName(url)+'=';
  return (request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(prefix))?.slice(prefix.length)||'';
}
function getToken(request,url) {
  const header=request.headers.get('Authorization');
  return header?.startsWith('Bearer ') ? header.slice(7) : mediaCookie(request,url);
}
async function session(request,env,url) {
  if(request.method!=='POST' || request.headers.get('Origin')!==url.origin) return json({error:'Запрос недоступен.'},403);
  const token=(request.headers.get('Authorization')||'').replace(/^Bearer /,'');
  let maxAge=0;
  if(token) {
    if(token.length>3800 || !/^[a-zA-Z0-9._-]+$/.test(token)) return json({error:'Некорректная сессия.'},400);
    // The same HTTP-only credential needs neither replacement nor an extension.
    // File requests still pass their bearer through the normal access check.
    if(token===mediaCookie(request,url)) return json({ok:true});
    const check=await fetch(env.SUPABASE_URL+'/auth/v1/user',{headers:{apikey:env.SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token}});
    if(!check.ok) return json({error:'Сессия истекла.'},401);
    maxAge=3600;
  }
  return json({ok:true},200,{'Set-Cookie':cookieName(url)+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(url.protocol==='https:'?'; Secure':'')});
}
async function files(request,env,url,id) {
  if(request.method==='POST') {
    if(id||request.headers.get('Origin')!==url.origin||!request.headers.has('Authorization')) return json({error:'Запрос недоступен.'},403);
  } else if(!['GET','HEAD'].includes(request.method)||!id) return json({error:'Файл недоступен.'},404);
  const upstream=new URL(env.SUPABASE_URL+'/functions/v1/talant-files');
  if(id) upstream.searchParams.set('id',id);
  for(const p of ['share','kind','name']) if(url.searchParams.has(p)) upstream.searchParams.set(p,url.searchParams.get(p));
  const headers=new Headers({apikey:env.SUPABASE_PUBLISHABLE_KEY});
  const token=getToken(request,url);
  if(token) headers.set('Authorization','Bearer '+token);
  for(const key of ['Range','Content-Type','Content-Length']) if(request.headers.has(key)) headers.set(key,request.headers.get(key));
  const r=await fetch(upstream,{method:request.method,headers,body:request.method==='POST'?request.body:undefined,redirect:'manual'});
  if(r.status>=300 && r.status<400) return json({error:'Хранилище недоступно.'},503);
  const out=new Headers(privateHeaders);
  for(const key of ['Content-Type','Content-Length','Content-Disposition','Content-Range','Accept-Ranges']) if(r.headers.has(key)) out.set(key,r.headers.get(key));
  return new Response(r.body,{status:r.status,headers:out});
}
async function calendar(context,url) {
  if(url.searchParams.has('user')) return json({error:'Укажите ссылку на портфолио.'},400);
  const share=url.searchParams.get('share')||'';
  const student=url.searchParams.get('student')||null;
  if(share.length>180 || (student && !/^[a-f0-9-]{36}$/i.test(student))) return json({error:'Портфолио недоступно.'},404);
  const token=share?'':getToken(context.request,url);
  if(!share&&!token) return json({error:'Портфолио недоступно.'},404);
  const headers={apikey:context.env.SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json'};
  if(token) headers.Authorization='Bearer '+token;
  const grant=await fetch(context.env.SUPABASE_URL+'/rest/v1/rpc/tn_student_profile',{method:'POST',headers,body:JSON.stringify({p_student:student,p_token:share,p_section:''})});
  if(!grant.ok) return json({error:'Портфолио недоступно.'},404);
  const profile=await grant.json();
  const name=profile?.github?.match(/^https:\/\/github\.com\/([a-z0-9-]{1,39})$/i)?.[1];
  if(!name) return json({error:'Профиль GitHub недоступен.'},404);
  const key=new Request(url.origin+'/api/internal-calendar/'+name.toLowerCase());
  const cache=caches.default;
  const cached=await cache.match(key);
  if(cached) return new Response(cached.body,{headers:{...privateHeaders,'Content-Type':'application/json'}});
  const source=await fetch('https://github.com/users/'+name+'/contributions',{headers:{'Accept':'text/html','Accept-Language':'en','User-Agent':'Talant-Narxoz'},redirect:'manual',signal:AbortSignal.timeout(7000)});
  if(source.status===404||source.status===410) return json({state:'not_found'});
  if(!source.ok) return json({state:'unavailable'},503);
  const cells=new Map(),tips=new Map();
  let current='';
  const rewriter=new HTMLRewriter().on('td.ContributionCalendar-day',{element(el){
    cells.set(el.getAttribute('id'),{date:el.getAttribute('data-date'),level:Number(el.getAttribute('data-level'))});
  }}).on('tool-tip[for^="contribution-day-"]',{element(el){current=el.getAttribute('for');tips.set(current,'');el.onEndTag(()=>{current='';});},text(chunk){if(current)tips.set(current,tips.get(current)+chunk.text);}});
  await rewriter.transform(source).arrayBuffer();
  const days=[];
  for(const [id,day] of cells) {
    const label=tips.get(id)?.trim().match(/^(No|[\d,]+) contributions? on /);
    if(!label || !/^\d{4}-\d\d-\d\d$/.test(day.date) || day.level<0 || day.level>4) return json({state:'unavailable'},503);
    days.push({...day,count:label[1]==='No'?0:Number(label[1].replaceAll(',',''))});
  }
  if(days.length<365||days.length>372) return json({state:'unavailable'},503);
  days.sort((a,b)=>a.date.localeCompare(b.date));
  const result=Response.json({state:'ready',days,updated_at:new Date().toISOString(),stale:false},{headers:{'Cache-Control':'public, max-age=3600','X-Content-Type-Options':'nosniff'}});
  context.waitUntil(cache.put(key,result.clone()));
  return new Response(result.body,{headers:{...privateHeaders,'Content-Type':'application/json'}});
}
export async function onRequest(context) {
  const {request,env}=context;
  const url=new URL(request.url);
  try {
    if(url.pathname==='/api/session') return await session(request,env,url);
    if(url.pathname==='/api/github' && request.method==='GET') return await calendar(context,url);
    const route=url.pathname.match(/^\/api\/files(?:\/([a-f0-9-]{36}))?$/i);
    if(route) return await files(request,env,url,route[1]);
    return json({error:'Страница не найдена.'},404);
  } catch { return json({error:'Сервис временно недоступен. Повторите попытку.'},503); }
}
