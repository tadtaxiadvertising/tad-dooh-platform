const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../apps/advertiser/node_modules/typescript');
const file = path.resolve(__dirname, '../packages/ui/components/AuthCallback.tsx');
const code = ts.transpileModule(fs.readFileSync(file,'utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText;

async function exercise(search, options={}) {
  const redirects=[],calls=[],writes=[],removed=[],pending=[];
  const config={role:'ADMIN',dashboardPath:'/admin/dashboard',updatePasswordPath:'/admin/update-password',loginPath:'/admin/login',tokenKey:'tad_admin_token',userKey:'tad_admin_user',onboardingPath:'/admin/onboarding'};
  const user={id:'fixture-subject',is_anonymous:false,app_metadata:{role:'ADMIN',entityId:null}};
  const session={access_token:'fixture-access',refresh_token:'fixture-refresh',user};
  const auth={
    getSession:async()=>{calls.push('getSession');return {data:{session:options.noSession?null:session},error:null};},
    getUser:async token=>{calls.push(['getUser',token]);return {data:{user:options.user??user},error:options.providerError?new Error('fixture unavailable'):null};},
    signOut:async()=>{calls.push('signOut');return {error:null};},
    setSession:async()=>({data:{session},error:null}),
  };
  const window={location:{search,hash:options.hash||'',pathname:'/admin/auth/callback',origin:'https://fixture.invalid'}};
  const module={exports:{}};
  const imports={
    react:{useRef:()=>({current:false}),useEffect:fn=>fn()},
    'react/jsx-runtime':{jsx:()=>null,jsxs:()=>null},
    'next/router':{useRouter:()=>({replace:p=>redirects.push(p)})},
    'lucide-react':{},
    '@tad/services/cookie-consent':{hasCookieConsent:()=>false,trackAnalyticsEvent:()=>{}},
    '@tad/services/session-cookies':{writeAccessTokenCookie:t=>writes.push(t),clearAuthCookies:()=>calls.push('clearCookies')},
    '@tad/services':{supabase:{auth},writeSsrSessionCookie:s=>writes.push(s),getPortalConfig:()=>config},
  };
  new Function('exports','module','require','window','localStorage','setTimeout','clearTimeout','fetch','console',code)(
    module.exports,module,name=>{assert.ok(Object.hasOwn(imports,name),name);return imports[name];},window,
    {setItem:(k,v)=>writes.push([k,v]),removeItem:k=>removed.push(k)},
    fn=>{pending.push(Promise.resolve().then(fn));return 0;},()=>{},
    async()=>{calls.push('exchange');return new Response('{}',{status:403});},{error(){},warn(){},log(){}});
  module.exports.AuthCallback({config});
  await Promise.all(pending);
  await new Promise(resolve=>setImmediate(resolve));
  return {redirects,calls,writes,removed};
}

for(const [label,search,options] of [
  ['missing provider','?next=/admin/dashboard',{}],
  ['unknown provider','?provider=unknown&next=/admin/dashboard',{}],
  ['PKCE dashboard','?provider=pkce&next=/admin/dashboard',{}],
  ['cross-portal recovery','?next=/advertiser/update-password',{}],
  ['recovery without session','?next=/admin/update-password',{noSession:true}],
  ['recovery wrong subject','?next=/admin/update-password',{user:{id:'other',is_anonymous:false,app_metadata:{role:'ADMIN'}}}],
  ['recovery wrong role','?next=/admin/update-password',{user:{id:'fixture-subject',is_anonymous:false,app_metadata:{role:'ADVERTISER'}}}],
  ['recovery provider error','?next=/admin/update-password',{providerError:true}],
  ['recovery pending driver marker','?next=/admin/update-password',{user:{id:'fixture-subject',is_anonymous:false,app_metadata:{role:'ADMIN',tad_driver_registration:'fixture'}}}],
  ['query upstream error','?error=access_denied&next=/admin/update-password',{}],
  ['hash upstream error','?next=/admin/update-password',{hash:'#error=access_denied&error_description=fixture-private-detail'}],
  ['conflicting recovery and OAuth','?provider=google&next=/admin/update-password',{}],
  ['duplicate routing parameters','?provider=pkce&next=/admin/update-password&next=/admin/dashboard',{}],
  ['duplicate provider','?provider=pkce&provider=google&next=/admin/update-password',{}],
  ['query error code','?error_code=otp_expired&next=/admin/update-password',{}],
  ['Google cross-portal navigation','?provider=google&next=/advertiser/dashboard',{}],
]){
  test('callback rejects '+label,async()=>{
    const r=await exercise(search,options);
    assert.equal(r.redirects.length,1);
    assert.match(r.redirects[0],/^\/admin\/login\?error=/);
    assert.doesNotMatch(r.redirects[0],/fixture-private-detail/);
    assert.ok(r.calls.includes('clearCookies'));
    assert.ok(!r.calls.includes('exchange'));
    assert.deepEqual(r.writes,[]);
  });
}
test('existing recovery callback verifies provider identity before exact recovery navigation',async()=>{
  const r=await exercise('?next=/admin/update-password');
  assert.deepEqual(r.redirects,['/admin/update-password']);
  assert.deepEqual(r.calls,['getSession',['getUser','fixture-access']]);
  assert.deepEqual(r.writes,[]);
});

test('Google callback retains backend authorization before dashboard navigation',async()=>{
  const r=await exercise('?provider=google&next=/admin/dashboard');
  assert.equal(r.calls.filter(x=>x==='exchange').length,1);
  assert.match(r.redirects[0],/^\/admin\/login\?error=/);
  assert.deepEqual(r.writes,[]);
});
