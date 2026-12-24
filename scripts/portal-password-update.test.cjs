const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../apps/advertiser/node_modules/typescript');

function load(relative, imports, globals={}) {
  const file=path.resolve(__dirname,'..',relative);
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true},
  }).outputText;
  const module={exports:{}};
  new Function('exports','module','require',...Object.keys(globals),code)(module.exports,module,name=>{
    assert.ok(Object.hasOwn(imports,name),name);
    return imports[name];
  },...Object.values(globals));
  return module.exports;
}

const config={role:'ADMIN',tokenKey:'tad_admin_token',userKey:'tad_admin_user',loginPath:'/admin/login'};
const user={id:'fixture-user',is_anonymous:false,app_metadata:{role:'ADMIN',entityId:'fixture-admin'}};
const session={user,access_token:'fixture-access',refresh_token:'fixture-refresh',expires_at:Math.floor(Date.now()/1000)+600};
const password='synthetic-password-only';

function fixture(options={}) {
  const calls=[];
  const original=options.session===null?null:{...session,...options.session};
  const shared={auth:{
    getSession:async()=>{calls.push('shared.getSession');return {data:{session:original},error:null};},
    getUser:async token=>{calls.push(['shared.getUser',token]);return {data:{user:options.verified??user},error:options.verifyError?new Error('synthetic provider error'):null};},
    updateUser:async()=>{calls.push('shared.updateUser');throw new Error('shared mutation forbidden');},
  }};
  const isolated={auth:{
    setSession:async pair=>{calls.push(['isolated.setSession',pair]);return {data:{session:options.installed??session,user:options.installed?.user??user},error:null};},
    getUser:async token=>{calls.push(['isolated.getUser',token]);return {data:{user:options.isolatedUser??user},error:null};},
    updateUser:async input=>{
      calls.push(['isolated.updateUser',Object.keys(input)]);
      if(options.throwWrite)throw new Error('synthetic lost response');
      return {data:{user:options.updatedUser??user},error:options.writeError?new Error('synthetic rejection'):null};
    },
    signOut:async args=>{calls.push(['isolated.signOut',args]);return {error:options.revokeError?new Error('synthetic revocation failure'):null};},
  }};
  const factory=()=>{calls.push('factory');return isolated;};
  return {calls,shared,isolated,factory};
}
function run(f) {
  const {updateVerifiedPortalPassword}=load('packages/services/portal-password-update.ts',{});
  return updateVerifiedPortalPassword(f.shared,f.factory,config,password);
}
for(const [label,options] of [
  ['missing session',{session:null}],
  ['anonymous user',{verified:{...user,is_anonymous:true}}],
  ['foreign role',{verified:{...user,app_metadata:{role:'DRIVER',entityId:'fixture-driver'}}}],
  ['different subject',{verified:{...user,id:'other'}}],
  ['different entity',{verified:{...user,app_metadata:{role:'ADMIN',entityId:'other'}}}],
  ['pending driver',{verified:{...user,app_metadata:{...user.app_metadata,tad_driver_registration:'fixture'}}}],
  ['provider failure',{verifyError:true}],
  ['expired session',{session:{expires_at:1}}],
  ['isolated credentials changed',{installed:{...session,access_token:'other'}}],
  ['isolated subject changed',{isolatedUser:{...user,id:'other'}}],
]){
  test('password write rejects '+label,async()=>{
    const f=fixture(options);
    assert.equal((await run(f)).kind,'denied');
    assert.ok(!f.calls.some(x=>Array.isArray(x)&&x[0]==='isolated.updateUser'));
    assert.ok(!f.calls.includes('shared.updateUser'));
  });
}
test('password update targets the isolated verified session exactly once and attempts global revocation',async()=>{
  const f=fixture();
  assert.deepEqual(await run(f),{kind:'updated',revocation:'confirmed'});
  assert.deepEqual(f.calls.filter(x=>Array.isArray(x)&&x[0]==='isolated.updateUser'),[['isolated.updateUser',['password']]]);
  assert.deepEqual(f.calls.at(-1),['isolated.signOut',{scope:'global'}]);
  assert.ok(!f.calls.includes('shared.updateUser'));
});
for(const options of [{throwWrite:true},{writeError:true},{updatedUser:{...user,id:'other'}}]){
  test('uncertain or rejected mutation returns no success or retry',async()=>{
    const f=fixture(options);
    assert.equal((await run(f)).kind,'outcome-unknown');
    assert.equal(f.calls.filter(x=>Array.isArray(x)&&x[0]==='isolated.updateUser').length,1);
    assert.ok(!f.calls.some(x=>Array.isArray(x)&&x[0]==='isolated.signOut'));
  });
}
test('confirmed write with failed revocation does not claim revoked sessions',async()=>{
  const f=fixture({revokeError:true});
  assert.deepEqual(await run(f),{kind:'updated',revocation:'unconfirmed'});
});

async function submitForm(decision) {
  const calls=[],removed=[],redirects=[],messages=[],pending=[];
  const refs=[];
  let stateIndex=0;
  const services={
    supabase:{auth:{
      updateUser:async()=>{calls.push('shared.updateUser');return {error:null};},
      signOut:async args=>{calls.push(['localSignOut',args]);return {error:null};},
    }},
    createIsolatedPasswordClient:()=>{throw new Error('helper fixture owns client');},
    updateVerifiedPortalPassword:async()=>{calls.push('verifiedUpdate');return decision;},
    UpdatePasswordSchema:{safeParse:()=>({success:true,data:{password}})},
    getPortalConfig:()=>config,
    getAuthCircuitBreaker:()=>({execute:fn=>fn()}),
  };
  const jsx=(type,props)=>({type,props});
  const {UpdatePassword}=load('packages/ui/components/UpdatePassword.tsx',{
    react:{useState:initial=>[stateIndex++<2?password:initial,value=>{if(typeof value==='string')messages.push(value);}],useEffect:()=>{},useRef:initial=>{const r={current:initial};refs.push(r);return r;}},
    'react/jsx-runtime':{jsx,jsxs:jsx},'next/router':{useRouter:()=>({pathname:'/admin/update-password',replace:p=>redirects.push(p)})},
    '@tad/services':services,'@tad/services/session-cookies':{clearAuthCookies:()=>calls.push('clearCookies')},
    'lucide-react':{},clsx:()=>'', 'next/head':()=>null,
    sonner:{toast:{success:msg=>messages.push(msg),warning:msg=>messages.push(msg)}},
  },{localStorage:{removeItem:key=>removed.push(key)},setTimeout:fn=>{pending.push(Promise.resolve().then(fn));return 0;}});
  function findForm(node) {
    if(Array.isArray(node))return node.map(findForm).find(Boolean);
    if(!node||typeof node!=='object')return null;
    if(node.type==='form')return node;
    return findForm(node.props?.children);
  }
  const form=findForm(UpdatePassword({config}));
  assert.ok(form);
  await Promise.all([form.props.onSubmit({preventDefault(){}}),form.props.onSubmit({preventDefault(){}})]);
  await Promise.all(pending);
  return {calls,removed,redirects,messages};
}
test('actual password form uses one verified mutation despite two simultaneous submits',async()=>{
  const r=await submitForm({kind:'updated',revocation:'confirmed'});
  assert.equal(r.calls.filter(x=>x==='verifiedUpdate').length,1);
  assert.ok(!r.calls.includes('shared.updateUser'));
  assert.ok(r.removed.includes('tad_admin_token_refresh'));
  assert.ok(r.calls.includes('clearCookies'));
  assert.deepEqual(r.redirects,['/admin/login']);
});
test('actual password form clears credentials without claiming success on ambiguous write',async()=>{
  const r=await submitForm({kind:'outcome-unknown'});
  assert.equal(r.calls.filter(x=>x==='verifiedUpdate').length,1);
  assert.ok(r.calls.includes('clearCookies'));
  assert.ok(r.removed.includes('tad_admin_token_refresh'));
  assert.ok(!r.messages.includes('Contraseña actualizada con éxito'));
  assert.match(r.redirects[0],/^\/admin\/login/);
});
