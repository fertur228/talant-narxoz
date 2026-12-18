import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequest} from '../functions/api/[[path]].js';
const origin='https://talant.example';
const env={SUPABASE_URL:'https://talant-project.example',SUPABASE_PUBLISHABLE_KEY:'public-test'};
const handle=(path,options={})=>onRequest({env,request:new Request(origin+path,options),waitUntil(){}});
test('Only the same origin may replace the file-session cookie',async()=>{
 assert.equal((await handle('/api/session',{method:'POST',headers:{Origin:'https://another.example'}})).status,403);
 const result=await handle('/api/session',{method:'POST',headers:{Origin:origin}});
 assert.match(result.headers.get('Set-Cookie'),/__Host-tn-media=;.*HttpOnly; SameSite=Strict; Max-Age=0; Secure/);
});
test('A matching media cookie is reused; a different bearer must be verified',async()=>{
 const prior=globalThis.fetch;
 const verified=[];
 globalThis.fetch=async(url,init)=>{
   assert.equal(url,env.SUPABASE_URL+'/auth/v1/user');
   verified.push(init.headers.Authorization);
   return new Response(null,{status:401});
 };
 try {
   const headers={Origin:origin,Cookie:'__Host-tn-media=first.token',Authorization:'Bearer first.token'};
   const reused=await handle('/api/session',{method:'POST',headers});
   assert.equal(reused.status,200);
   assert.equal(reused.headers.get('Set-Cookie'),null);
   assert.equal(verified.length,0);
   const changed=await handle('/api/session',{method:'POST',headers:{...headers,Authorization:'Bearer other.token'}});
   assert.equal(changed.status,401);
   assert.equal(changed.headers.get('Set-Cookie'),null);
   assert.deepEqual(verified,['Bearer other.token']);
 } finally {globalThis.fetch=prior;}
});
test('File gateway forwards a single read grant, supports ranges, and never caches files',async()=>{
 const prior=globalThis.fetch;
 let seen;
 globalThis.fetch=async(url,init)=>{seen={url:String(url),headers:init.headers};return new Response('abc',{status:206,headers:{'Content-Range':'bytes 0-2/21','Content-Type':'application/pdf'}});};
 try {
   const id='11223344-1122-3344-5566-778899aabbcc';
   const result=await handle('/api/files/'+id+'?share=valid&url=https://other.example',{headers:{Range:'bytes=0-2',Cookie:'__Host-tn-media=abc.def.ghi'}});
   assert.equal(seen.headers.get('Range'),'bytes=0-2');assert.equal(seen.headers.get('Authorization'),'Bearer abc.def.ghi');
   assert.equal(new URL(seen.url).searchParams.get('id'),id);assert.equal(new URL(seen.url).searchParams.has('url'),false);
   assert.equal(result.status,206);assert.equal(result.headers.get('Cache-Control'),'private, no-store');
   assert.equal(result.headers.get('Content-Range'),'bytes 0-2/21');assert.equal(await result.text(),'abc');
 } finally {globalThis.fetch=prior;}
});
test('Upload requires bearer credentials; malformed GitHub logins do not leave the site',async()=>{
 assert.equal((await handle('/api/files?kind=avatar',{method:'POST',headers:{Origin:origin}})).status,403);
 assert.equal((await handle('/api/github?user=bad%2Fname')).status,400);
});
