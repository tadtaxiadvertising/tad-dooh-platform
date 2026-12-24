const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../apps/advertiser/node_modules/typescript');

function load(relative, imports) {
  const file=path.resolve(__dirname,'..',relative);
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true},
  }).outputText;
  const module={exports:{}};
  new Function('exports','module','require',code)(module.exports,module,name=>{
    assert.ok(Object.hasOwn(imports,name),name);
    return imports[name];
  });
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
