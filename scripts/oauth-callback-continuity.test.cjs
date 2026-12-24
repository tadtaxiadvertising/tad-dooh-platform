const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../apps/advertiser/node_modules/typescript');
const filename = path.resolve(__dirname, '../packages/ui/components/AuthCallback.tsx');
const javascript = ts.transpileModule(fs.readFileSync(filename, 'utf8') + '\nexport { exchangeWithBackend };', {
  compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
}).outputText;

async function exercise(options = {}) {
  const calls = [], redirects = [], writes = [], removed = [];
  const original = {access_token:'fixture-original', refresh_token:'fixture-refresh', user:{id:'fixture-subject',email:'fixture@example.invalid',app_metadata:{role:'GUEST'}}};
  const user = {id:original.user.id, email:original.user.email,role:'ADVERTISER',entityId:'fixture-entity'};
  const approved = {access_token:'fixture-approved',refresh_token:'fixture-rotated',user};
  const installed = {access_token:approved.access_token,refresh_token:approved.refresh_token,user:{...original.user,app_metadata:{role:user.role,entityId:user.entityId}}};
  const config = {role:'ADVERTISER',tokenKey:'tad_advertiser_token',userKey:'tad_advertiser_user',loginPath:'/advertiser/login',onboardingPath:'/advertiser/onboarding'};
  let current = original;
  const supabase = {auth:{
    getSession: async () => ({data:{session:current},error:null}),
    setSession: async pair => {
      calls.push('setSession');
      if(options.installError) return {data:{session:null},error:new Error('fixture install failed')};
      current = options.installed || installed;
      return {data:{session:current},error:null};
    },
    signOut: async () => {calls.push('signOut');current=null;return {error:null};},
  }};
  const imports = {
    'react':{}, 'react/jsx-runtime':{},'next/router':{},'lucide-react':{},
    '@tad/services/cookie-consent':{hasCookieConsent:()=>false,trackAnalyticsEvent:()=>{}},
    '@tad/services/session-cookies':{writeAccessTokenCookie:t=>writes.push(['cookie',t]),clearAuthCookies:()=>calls.push('clearCookies')},
    '@tad/services':{supabase,writeSsrSessionCookie:s=>writes.push(['ssr',s?.access_token])},
  };
  const module = {exports:{}};
  const fetchFixture = async (url, init) => {
    calls.push(['fetch',url,init.redirect]);
    if(options.networkError) throw new Error('fixture network error');
    return new Response(JSON.stringify(options.body ?? approved),{status:options.status ?? 200});
  };
  new Function('exports','require','module','process','fetch','localStorage','setTimeout','console',javascript)(
    module.exports,name=>{assert.ok(Object.hasOwn(imports,name),name);return imports[name];},module,{env:{}},fetchFixture,
    {setItem:(k,v)=>writes.push([k,v]),removeItem:k=>removed.push(k)},fn=>{fn();return 0;},{error(){},warn(){},log(){}});
  await module.exports.exchangeWithBackend(config,'/advertiser/dashboard',{replace:p=>redirects.push(p)});
  return {calls,redirects,writes,removed};
}
for(const [label,options] of [
  ['ambiguous network error',{networkError:true}],
  ['404 response',{status:404}],
  ['503 response',{status:503}],
  ['missing user',{body:{access_token:'fixture-approved',refresh_token:'fixture-rotated'}}],
  ['wrong subject',{body:{access_token:'fixture-approved',refresh_token:'fixture-rotated',user:{id:'other',role:'ADVERTISER'}}}],
  ['wrong role',{body:{access_token:'fixture-approved',refresh_token:'fixture-rotated',user:{id:'fixture-subject',role:'ADMIN'}}}],
  ['missing refresh',{body:{access_token:'fixture-approved',user:{id:'fixture-subject',role:'ADVERTISER'}}}],
  ['SDK install failure',{installError:true}],
  ['SDK installs different credentials',{installed:{access_token:'different',refresh_token:'different',user:{id:'fixture-subject',app_metadata:{role:'ADVERTISER'}}}}],
]){
  test('OAuth callback fails closed without replay or partial persistence: '+label,async()=>{
    const r=await exercise(options);
    assert.deepEqual(r.calls.filter(Array.isArray),[['fetch','/api/proxy/auth/oauth/exchange','error']]);
    assert.deepEqual(r.writes,[]);
    assert.match(r.redirects[0],/^\/advertiser\/login\?error=/);
    assert.ok(r.calls.includes('clearCookies'));
    assert.ok(r.removed.includes('tad_advertiser_token_refresh'));
  });
}
test('OAuth callback installs verified pair before persisting and redirects to dashboard',async()=>{
  const r=await exercise();
  assert.deepEqual(r.calls.filter(Array.isArray),[['fetch','/api/proxy/auth/oauth/exchange','error']]);
  assert.ok(r.calls.includes('setSession'));
  assert.ok(r.writes.some(([key,value])=>key==='ssr'&&value==='fixture-approved'));
  assert.ok(r.writes.some(([key,value])=>key==='tad_advertiser_token_refresh'&&value==='fixture-rotated'));
  assert.deepEqual(r.redirects,['/advertiser/dashboard']);
});
