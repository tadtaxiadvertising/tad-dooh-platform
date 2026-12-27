// Disposable real Chromium contract. No production origin, media or keys.
const assert = require("node:assert/strict");
const { createHash, createPublicKey, verify, randomUUID } = require("node:crypto");
const { readFileSync, mkdtempSync, rmSync } = require("node:fs");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const { chromium } = createRequire(path.join(root, "apps/driver/package.json"))("playwright");
function compile(relative) {
  const source = readFileSync(path.join(root, relative), "utf8");
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics.length, 0);
  return result.outputText;
}
const modules = new Map([
  ["/identity.js", compile("apps/player/src/device-key-storage.candidate.ts")],
  ["/queue.js", compile("apps/player/src/playback-queue-storage.ts")],
  ["/individual.js", compile("apps/player/src/playback-individual-storage.candidate.ts")],
  ["/playback-individual-storage.candidate", compile("apps/player/src/playback-individual-storage.candidate.ts")],
  ["/device-key-storage.candidate", compile("apps/player/src/device-key-storage.candidate.ts")],
  ["/playback-individual-delivery.candidate", compile("apps/player/src/playback-individual-delivery.candidate.ts")],
  ["/signed.js", compile("apps/player/src/playback-signed-delivery.candidate.ts")],
]);
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><title>Disposable identity fixture</title>");
  } else if (modules.has(req.url)) {
    res.setHeader("Content-Type", "application/javascript");
    res.end(modules.get(req.url));
  } else {
    res.writeHead(404);
    res.end();
  }
});
const profile = mkdtempSync(path.join(os.tmpdir(), "tad-key-fixture-"));
let context;
async function main() {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      headless: true, serviceWorkers: "block",
    });
    await context.route("**/*", route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = context.pages()[0] || await context.newPage();
    await page.goto(origin);
    await page.evaluate(async () => {
      window.identity = await import("/identity.js");
      window.queueStorage = await import("/queue.js");
      window.individual = await import("/individual.js");
      window.signedDelivery = await import("/signed.js");
      window.queueDb = await new Promise((resolve, reject) => {
        const r = indexedDB.open("tad_playback_queue", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("events", { keyPath: "id" });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      window.readQueue = () => new Promise((resolve, reject) => {
        const tx = window.queueDb.transaction("events", "readonly");
        const request = tx.objectStore("events").getAll();
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    });
    return page;
  }
  let page = await launch();
  const zero = "0".repeat(64);
  assert.equal(await page.evaluate(f => window.identity.loadDeviceKey(f), zero), null);
  await page.evaluate(async () => {
    const event = {device_id:"fixture-device",video_id:"fixture-video",timestamp:1700000000000,event_type:"play_start"};
    await window.queueStorage.persistPlaybackEvent(window.queueDb, "events", event, event.device_id);
  });
  const before = await page.evaluate(() => window.readQueue());
  assert.equal(before.length, 1);
  const enrolled = await page.evaluate(async () => {
    const results = await Promise.allSettled([
      window.identity.prepareFirstDeviceKey(),
      window.identity.prepareFirstDeviceKey(),
    ]);
    const winners = results.filter(x => x.status === "fulfilled");
    if (winners.length !== 1 || results.filter(x => x.status === "rejected").length !== 1) {
      throw new Error("Expected exactly one persisted key");
    }
    const handle = winners[0].value;
    return {fingerprint:handle.fingerprint, spki:Array.from(new Uint8Array(handle.publicKeySpki)), extractable:handle.privateKey.extractable};
  });
  assert.equal(enrolled.extractable, false);
  const spki = Buffer.from(enrolled.spki);
  assert.equal(spki.length, 91);
  assert.equal(createHash("sha256").update(spki).digest("hex"), enrolled.fingerprint);
  const publicKey = createPublicKey({key:spki,format:"der",type:"spki"});
  await context.close();
  context = undefined;
  // Full browser shutdown and restart, same isolated profile and origin.
  page = await launch();
  const challenge = Buffer.from("TAD synthetic persisted-key proof");
  const proof = await page.evaluate(async ({fingerprint, bytes}) => {
    const handle = await window.identity.loadDeviceKey(fingerprint);
    if (!handle) throw new Error("Persisted key missing");
    let exportDenied = false;
    try { await crypto.subtle.exportKey("pkcs8", handle.privateKey); }
    catch (error) { exportDenied = error.name === "InvalidAccessError"; }
    const sig = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},handle.privateKey,Uint8Array.from(bytes));
    return {fingerprint:handle.fingerprint, exportDenied, signature:Array.from(new Uint8Array(sig))};
  }, {fingerprint:enrolled.fingerprint,bytes:[...challenge]});
  assert.equal(proof.fingerprint, enrolled.fingerprint);
  assert.equal(proof.exportDenied, true);
  assert.equal(verify("sha256",challenge,{key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(proof.signature)),true);
  await assert.rejects(page.evaluate(f => window.identity.loadDeviceKey(f),zero), /IDENTITY_FINGERPRINT_MISMATCH/);
  await assert.rejects(page.evaluate(() => window.identity.prepareFirstDeviceKey()), /IDENTITY_STORAGE_WRITE_FAILED/);
  assert.deepEqual(await page.evaluate(() => window.readQueue()),before);
  console.log("PASS persisted non-extractable key and exact fingerprint across browser restart");
  const deviceRowId=randomUUID(), rotation={requestId:randomUUID(),deviceRowId,generation:"1"};
  const oldScope={deviceRowId,generation:"1",deviceId:"fixture-device"};
  const newScope={...oldScope,generation:"2"};
  const queued=await page.evaluate(async ({oldScope,newScope})=>{
    for(const scope of [oldScope,newScope]){
      const event=window.individual.prepareIndividualPlayback(scope,
        {videoId:"fixture-video",eventType:"END",occurredAtMs:1700000000123,lat:null,lng:null});
      await window.individual.persistIndividualPlayback(event);
    }
    return [await window.individual.readIndividualPlayback(oldScope,200),await window.individual.readIndividualPlayback(newScope,200)];
  },{oldScope,newScope});
  assert.equal(queued[0].length,1);assert.equal(queued[1].length,1);
  const readQueues=()=>page.evaluate(async ({oldScope,newScope})=>[
    await window.individual.readIndividualPlayback(oldScope,200),
    await window.individual.readIndividualPlayback(newScope,200)
  ],{oldScope,newScope});
  assert.equal(await page.evaluate(scope=>window.identity.readPreparedRotationKey(scope),rotation),null);
  assert.equal(await page.evaluate(({scope,fp})=>window.identity.loadRotationDeviceKey(scope,fp),{scope:rotation,fp:enrolled.fingerprint}),null);
  for(const generation of ["0","01","9223372036854775807"]){
    await assert.rejects(page.evaluate(scope=>window.identity.prepareRotationDeviceKey(scope),{...rotation,generation}),/IDENTITY_ROTATION_SCOPE_INVALID/);
  }
  // Two actual browser tabs compete on one request. Only one add commits.
  const tab=await context.newPage();await tab.goto(origin);
  await tab.evaluate(async()=>{window.identity=await import("/identity.js");});
  const prepare=target=>target.evaluate(async scope=>{
    const descriptor=await window.identity.prepareRotationDeviceKey(scope);
    if(Object.hasOwn(descriptor,"privateKey"))throw Error("Staged public descriptor exposed private handle");
    return {fingerprint:descriptor.fingerprint,spki:[...new Uint8Array(descriptor.publicKeySpki)]};
  },rotation);
  const race=await Promise.allSettled([prepare(page),prepare(tab)]);
  const accepted=race.filter(x=>x.status==="fulfilled"),denied=race.filter(x=>x.status==="rejected");
  assert.equal(accepted.length,1);assert.equal(denied.length,1);
  assert.match(String(denied[0].reason),/IDENTITY_STORAGE_WRITE_FAILED/);
  const staged=accepted[0].value;
  assert.notEqual(staged.fingerprint,enrolled.fingerprint);
  assert.equal(createHash("sha256").update(Buffer.from(staged.spki)).digest("hex"),staged.fingerprint);
  const readPrepared=()=>page.evaluate(async scope=>{
    const value=await window.identity.readPreparedRotationKey(scope);
    return value&&{fingerprint:value.fingerprint,spki:[...new Uint8Array(value.publicKeySpki)]};
  },rotation);
  assert.deepEqual(await readPrepared(),staged);
  await assert.rejects(prepare(page),/IDENTITY_STORAGE_WRITE_FAILED/);
  for(const bad of [{...rotation,deviceRowId:randomUUID()},{...rotation,generation:"2"}]){
    await assert.rejects(page.evaluate(scope=>window.identity.readPreparedRotationKey(scope),bad),/IDENTITY_ROTATION_SCOPE_MISMATCH/);
  }
  await assert.rejects(page.evaluate(({scope,fp})=>window.identity.loadRotationDeviceKey(scope,fp),{scope:rotation,fp:enrolled.fingerprint}),/IDENTITY_FINGERPRINT_MISMATCH/);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_ROTATION_KEY_STAGING_CONCURRENCY_PASS");
  await context.close();context=undefined;
  page=await launch();
  assert.deepEqual(await readPrepared(),staged);
  const stagedProof=await page.evaluate(async ({scope,fp,bytes})=>{
    const handle=await window.identity.loadRotationDeviceKey(scope,fp);
    if(!handle||handle.privateKey.extractable)throw Error("Invalid recovered rotation key");
    let exportDenied=false;
    try{await crypto.subtle.exportKey("pkcs8",handle.privateKey);}
    catch(error){exportDenied=error.name==="InvalidAccessError";}
    const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},handle.privateKey,Uint8Array.from(bytes));
    return {exportDenied,signature:[...new Uint8Array(signature)]};
  },{scope:rotation,fp:staged.fingerprint,bytes:[...challenge]});
  assert.equal(stagedProof.exportDenied,true);
  const stagedPublic=createPublicKey({key:Buffer.from(staged.spki),format:"der",type:"spki"});
  assert.equal(verify("sha256",challenge,{key:stagedPublic,dsaEncoding:"ieee-p1363"},Buffer.from(stagedProof.signature)),true);
  assert.equal(verify("sha256",challenge,{key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(stagedProof.signature)),false);
  assert.equal(await page.evaluate(async fp=>(await window.identity.loadDeviceKey(fp)).fingerprint,enrolled.fingerprint),enrolled.fingerprint);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_ROTATION_KEY_STAGING_RESTART_PASS");

  // Synthetic confirmation only: no real authenticated server adapter.
  const expected={requestId:rotation.requestId,deviceRowId,ownerId:"fixture-owner",
    sourceGeneration:"1",sourceFingerprint:enrolled.fingerprint,fingerprint:staged.fingerprint};
  const confirmation={version:"TAD-ROTATION-CONFIRMATION-V1",outcome:"COMMITTED_NEW",
    requestId:expected.requestId,deviceRowId,ownerId:expected.ownerId,
    sourceGeneration:"1",generation:"2",fingerprint:expected.fingerprint};
  const confirm=(target,e=expected,c=confirmation)=>target.evaluate(
    ({e,c})=>window.identity.recordRotationConfirmationCandidate(e,c),{e,c});
  for(const bad of ["COMMITTED_NEW",null,{...confirmation,generation:"02"},
    {...confirmation,ownerId:"wrong"},{...confirmation,deviceRowId:randomUUID()},
    {...confirmation,requestId:randomUUID()},{...confirmation,sourceGeneration:"2"},
    {...confirmation,fingerprint:enrolled.fingerprint},{...confirmation,outcome:"DENIED"},
    {...confirmation,unexpected:true}]){
    await assert.rejects(confirm(page,expected,bad),/IDENTITY_CONFIRMATION_INVALID/);
  }
  const missing={...expected,requestId:randomUUID()};
  await assert.rejects(confirm(page,missing,{...confirmation,requestId:missing.requestId}),
    /IDENTITY_CONFIRMATION_KEY_MISSING/);
  // Force an actual IndexedDB transaction abort after the pointer put succeeds.
  await assert.rejects(page.evaluate(async ({e,c})=>{
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      const request=original.apply(this,args);
      if(args[0]?.id==="confirmed-current:"+e.deviceRowId){
        request.addEventListener("success",()=>this.transaction.abort(),{once:true});
      }
      return request;
    };
    try{return await window.identity.recordRotationConfirmationCandidate(e,c);}
    finally{IDBObjectStore.prototype.put=original;}
  },{e:expected,c:confirmation}),/IDENTITY_CONFIRMATION_WRITE_FAILED/);
  const peer=await context.newPage();await peer.goto(origin);
  await peer.evaluate(async()=>{window.identity=await import("/identity.js");});
  const confirmations=await Promise.all([confirm(page),confirm(peer)]);
  assert.deepEqual(confirmations.sort(),["RECORDED","REPLAY"]);
  assert.equal(await confirm(page,expected,{...confirmation,outcome:"COMMITTED_REPLAY"}),"REPLAY");
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_ROTATION_CONFIRMATION_ATOMIC_CONCURRENCY_PASS");
  await context.close();context=undefined;
  page=await launch();
  assert.equal(await confirm(page,expected,{...confirmation,outcome:"COMMITTED_REPLAY"}),"REPLAY");
  const nextRotation={requestId:randomUUID(),deviceRowId,generation:"2"};
  const nextFp=await page.evaluate(async scope=>
    (await window.identity.prepareRotationDeviceKey(scope)).fingerprint,nextRotation);
  const nextExpected={...expected,requestId:nextRotation.requestId,sourceGeneration:"2",
    sourceFingerprint:expected.fingerprint,fingerprint:nextFp};
  const nextConfirmation={...confirmation,requestId:nextRotation.requestId,
    sourceGeneration:"2",generation:"3",fingerprint:nextFp};
  await assert.rejects(confirm(page,{...nextExpected,ownerId:"wrong"},
    {...nextConfirmation,ownerId:"wrong"}),/IDENTITY_CONFIRMATION_CONFLICT/);
  await assert.rejects(confirm(page,{...nextExpected,sourceFingerprint:enrolled.fingerprint},
    nextConfirmation),/IDENTITY_CONFIRMATION_CONFLICT/);
  assert.equal(await confirm(page,nextExpected,nextConfirmation),"RECORDED");
  await assert.rejects(confirm(page),/IDENTITY_CONFIRMATION_CONFLICT/);
  assert.equal(await confirm(page,nextExpected,{...nextConfirmation,outcome:"COMMITTED_REPLAY"}),"REPLAY");
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_ROTATION_CONFIRMATION_RESTART_MONOTONIC_PASS");

  // An exact server-shaped confirmation alone cannot bridge revoked generations.
  // The known local pointer is generation 3; simulate remote revocation to 5.
  const gapScope={requestId:randomUUID(),deviceRowId,generation:"5"};
  const gapFp=await page.evaluate(async scope=>
    (await window.identity.prepareRotationDeviceKey(scope)).fingerprint,gapScope);
  const gapExpected={...nextExpected,requestId:gapScope.requestId,sourceGeneration:"5",
    sourceFingerprint:nextFp,fingerprint:gapFp};
  const gapConfirmation={...nextConfirmation,requestId:gapScope.requestId,
    sourceGeneration:"5",generation:"6",fingerprint:gapFp};
  for(const outcome of ["COMMITTED_NEW","COMMITTED_REPLAY"]){
    await assert.rejects(confirm(page,gapExpected,{...gapConfirmation,outcome}),
      /IDENTITY_CONFIRMATION_CONFLICT/);
  }
  // The staged key is retained, but the current pointer has not moved.
  assert.equal(await page.evaluate(async scope=>
    (await window.identity.readPreparedRotationKey(scope)).fingerprint,gapScope),gapFp);
  assert.equal(await confirm(page,nextExpected,{...nextConfirmation,outcome:"COMMITTED_REPLAY"}),"REPLAY");
  // An unenrolled device row cannot bootstrap a later source generation either.
  const unboundScope={requestId:randomUUID(),deviceRowId:randomUUID(),generation:"3"};
  const unboundFp=await page.evaluate(async scope=>
    (await window.identity.prepareRotationDeviceKey(scope)).fingerprint,unboundScope);
  const unboundExpected={...expected,requestId:unboundScope.requestId,
    deviceRowId:unboundScope.deviceRowId,sourceGeneration:"3",fingerprint:unboundFp};
  await assert.rejects(confirm(page,unboundExpected,{...confirmation,
    requestId:unboundScope.requestId,deviceRowId:unboundScope.deviceRowId,
    sourceGeneration:"3",generation:"4",fingerprint:unboundFp}),/IDENTITY_CONFIRMATION_CONFLICT/);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_ROTATION_UNAUTHORIZED_GENERATION_GAP_DENIED_PASS");

  // Explicit recovery is a separate protocol. Synthetic independently
  // approved fields match the committed PostgreSQL projection contract.
  const recoveryExpected={recoveryId:randomUUID(),requestId:gapScope.requestId,
    deviceRowId,ownerId:expected.ownerId,previousGeneration:"3",previousFingerprint:nextFp,
    sourceGeneration:"5",fingerprint:gapFp};
  const recoveryResponse={...recoveryExpected,generation:"6",version:"TAD-DEVICE-RECOVERY-V1",
    outcome:"COMMITTED_REPLAY"};
  const recover=(target,e=recoveryExpected,c=recoveryResponse)=>target.evaluate(
    ({e,c})=>window.identity.recordDeviceRecoveryCandidate(e,c),{e,c});
  const extraScopes=["3","5","6"].map(generation=>({...oldScope,generation}));
  const extraQueued=await page.evaluate(async scopes=>{
    for(const scope of scopes){
      const event=window.individual.prepareIndividualPlayback(scope,
        {videoId:"fixture-recovery-video",eventType:"END",occurredAtMs:1700000000456,lat:null,lng:null});
      await window.individual.persistIndividualPlayback(event);
    }
    return Promise.all(scopes.map(scope=>window.individual.readIndividualPlayback(scope,200)));
  },extraScopes);
  assert.deepEqual(extraQueued.map(rows=>rows.length),[1,1,1]);
  const readExtra=()=>page.evaluate(scopes=>Promise.all(
    scopes.map(scope=>window.individual.readIndividualPlayback(scope,200))),extraScopes);
  const confirmedKey={requestId:gapScope.requestId,deviceRowId,ownerId:expected.ownerId,
    sourceGeneration:"5",fingerprint:gapFp,recoveryId:recoveryExpected.recoveryId};
  const signedScope=extraScopes[2];
  // Synthetic exchange returns no receipt unless explicitly requested.
  // The Node verifier below is independent of browser WebCrypto.
  const signedFlush=(identity=confirmedKey,scope=signedScope,mode="empty",ackId=null)=>
    page.evaluate(async ({identity,scope,mode,ackId})=>{
      const calls=[];
      const result=await window.signedDelivery.flushConfirmedSignedIndividualPlayback(scope,identity,
        async (proof,body)=>{
          calls.push({proof,body});
          if(mode==="offline")throw new Error("fixture-offline");
          const events=JSON.parse(body);
          const receipts=mode==="ack"?events.filter(e=>e.eventId===ackId)
            .map(event=>({status:"RECEIVED_NEW",event})):[];
          return new Response(JSON.stringify({protocol:"TAD-POP-RECEIPT-V1",receipts}),
            {status:200,headers:{"Content-Type":"application/json"}});
        },200);
      return {result,calls};
    },{identity,scope,mode,ackId});
  await assert.rejects(signedFlush(),/IDENTITY_CONFIRMED_KEY_CONFLICT/);
  assert.deepEqual(await readExtra(),extraQueued);
  for(const bad of ["COMMITTED_REPLAY",null,gapConfirmation,
    {...recoveryResponse,version:"TAD-ROTATION-CONFIRMATION-V1"},
    {...recoveryResponse,outcome:"COMMITTED_NEW"},
    {...recoveryResponse,recoveryId:randomUUID()},
    {...recoveryResponse,requestId:randomUUID()},
    {...recoveryResponse,deviceRowId:randomUUID()},
    {...recoveryResponse,ownerId:"wrong"},
    {...recoveryResponse,previousGeneration:"2"},
    {...recoveryResponse,previousFingerprint:enrolled.fingerprint},
    {...recoveryResponse,sourceGeneration:"4"},
    {...recoveryResponse,generation:"06"},
    {...recoveryResponse,fingerprint:enrolled.fingerprint},
    {...recoveryResponse,extra:true}]){
    await assert.rejects(recover(page,recoveryExpected,bad),/IDENTITY_RECOVERY_INVALID/);
  }
  for(const invalid of [{previousGeneration:"03"},{previousGeneration:"5"},
    {sourceGeneration:"36"},{previousFingerprint:gapFp}]){
    await assert.rejects(recover(page,{...recoveryExpected,...invalid},recoveryResponse),
      /IDENTITY_RECOVERY_EXPECTED_INVALID/);
  }
  for(const wrong of [{ownerId:"wrong"},{previousGeneration:"2"},
    {previousFingerprint:enrolled.fingerprint}]){
    await assert.rejects(recover(page,{...recoveryExpected,...wrong},{...recoveryResponse,...wrong}),
      /IDENTITY_RECOVERY_CONFLICT/);
  }
  const missingRequest=randomUUID();
  await assert.rejects(recover(page,{...recoveryExpected,requestId:missingRequest},
    {...recoveryResponse,requestId:missingRequest}),/IDENTITY_RECOVERY_KEY_MISSING/);
  await assert.rejects(recover(page,{...recoveryExpected,fingerprint:enrolled.fingerprint},
    {...recoveryResponse,fingerprint:enrolled.fingerprint}),/IDENTITY_FINGERPRINT_MISMATCH/);
  // Force actual transaction abort after the new pointer write succeeds.
  await assert.rejects(page.evaluate(async ({e,c})=>{
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      const request=original.apply(this,args);
      if(args[0]?.id==="confirmed-current:"+e.deviceRowId){
        request.addEventListener("success",()=>this.transaction.abort(),{once:true});
      }
      return request;
    };
    try{return await window.identity.recordDeviceRecoveryCandidate(e,c);}
    finally{IDBObjectStore.prototype.put=original;}
  },{e:recoveryExpected,c:recoveryResponse}),/IDENTITY_RECOVERY_WRITE_FAILED/);
  assert.equal(await confirm(page,nextExpected,{...nextConfirmation,outcome:"COMMITTED_REPLAY"}),"REPLAY");
  const recoveryPeer=await context.newPage();await recoveryPeer.goto(origin);
  await recoveryPeer.evaluate(async()=>{window.identity=await import("/identity.js");});
  assert.deepEqual((await Promise.all([recover(page),recover(recoveryPeer)])).sort(),["RECORDED","REPLAY"]);
  assert.equal(await recover(page),"REPLAY");
  const conflictingId=randomUUID();
  await assert.rejects(recover(page,{...recoveryExpected,recoveryId:conflictingId},
    {...recoveryResponse,recoveryId:conflictingId}),/IDENTITY_RECOVERY_CONFLICT/);
  await assert.rejects(confirm(page,gapExpected,gapConfirmation),/IDENTITY_CONFIRMATION_CONFLICT/);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await readExtra(),extraQueued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_AUTHORIZED_RECOVERY_ATOMIC_CONCURRENCY_PASS");
  await context.close();context=undefined;
  page=await launch();
  assert.equal(await recover(page),"REPLAY");
  for(const [scope,fp] of [[rotation,staged.fingerprint],[nextRotation,nextFp],[gapScope,gapFp]]){
    assert.equal(await page.evaluate(async ({scope,fp})=>
      (await window.identity.loadRotationDeviceKey(scope,fp)).fingerprint,{scope,fp}),fp);
  }
  assert.equal(await page.evaluate(async fp=>(await window.identity.loadDeviceKey(fp)).fingerprint,enrolled.fingerprint),enrolled.fingerprint);
  const signed=await signedFlush();
  assert.deepEqual(signed.result,{attempted:1,removed:0});
  assert.equal(signed.calls.length,1);
  const {proof:signedProof,body:signedBody}=signed.calls[0];
  assert.deepEqual(JSON.parse(signedBody),extraQueued[2]);
  assert.equal(signedProof.deviceRowId,deviceRowId);
  assert.equal(signedProof.generation,"6");
  const signedDer=Buffer.from(signedProof.publicKeySpki,"base64url");
  assert.equal(createHash("sha256").update(signedDer).digest("hex"),gapFp);
  const signedTranscript=Buffer.from(JSON.stringify(["TAD-POP-SIGNED-RECEIPT-V1",
    deviceRowId,"6",signedProof.issuedAtMs,createHash("sha256").update(signedBody).digest("hex")]));
  const signedBytes=Buffer.from(signedProof.signature,"base64url");
  assert.ok(verify("sha256",signedTranscript,{key:createPublicKey({key:signedDer,format:"der",type:"spki"}),
    dsaEncoding:"ieee-p1363"},signedBytes));
  assert.equal(verify("sha256",signedTranscript,{key:publicKey,dsaEncoding:"ieee-p1363"},signedBytes),false);
  for(const bad of [{ownerId:"wrong"},{recoveryId:randomUUID()},{recoveryId:undefined}]){
    await assert.rejects(signedFlush({...confirmedKey,...bad}),/IDENTITY_CONFIRMED_KEY_CONFLICT/);
  }
  await assert.rejects(signedFlush({...confirmedKey,fingerprint:enrolled.fingerprint}),/IDENTITY_FINGERPRINT_MISMATCH/);
  await assert.rejects(signedFlush(confirmedKey,extraScopes[0]),/POP_SIGNED_SCOPE_CONFLICT/);
  await assert.rejects(signedFlush(confirmedKey,signedScope,"offline"),/fixture-offline/);
  assert.deepEqual(await readExtra(),extraQueued);
  const ackEvent=await page.evaluate(async scope=>{
    const event=window.individual.prepareIndividualPlayback(scope,
      {videoId:"fixture-signed-ack",eventType:"END",occurredAtMs:1700000000789,lat:null,lng:null});
    await window.individual.persistIndividualPlayback(event);return event;
  },signedScope);
  const acknowledged=await signedFlush(confirmedKey,signedScope,"ack",ackEvent.eventId);
  assert.deepEqual(acknowledged.result,{attempted:2,removed:1});
  assert.deepEqual(await readExtra(),extraQueued);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_CONFIRMED_RECOVERY_SIGNED_DELIVERY_PASS");
  // Ordinary consecutive confirmation can proceed from the recovered pointer.
  const afterScope={requestId:randomUUID(),deviceRowId,generation:"6"};
  const afterFp=await page.evaluate(async scope=>
    (await window.identity.prepareRotationDeviceKey(scope)).fingerprint,afterScope);
  const afterExpected={...expected,requestId:afterScope.requestId,sourceGeneration:"6",
    sourceFingerprint:gapFp,fingerprint:afterFp};
  const afterConfirmation={...confirmation,requestId:afterScope.requestId,
    sourceGeneration:"6",generation:"7",fingerprint:afterFp};
  assert.equal(await confirm(page,afterExpected,afterConfirmation),"RECORDED");
  await assert.rejects(recover(page),/IDENTITY_RECOVERY_CONFLICT/);
  await assert.rejects(signedFlush(),/IDENTITY_CONFIRMED_KEY_CONFLICT/);
  assert.deepEqual(await readExtra(),extraQueued);
  console.log("TAD_PLAYER_STALE_CONFIRMED_SIGNING_DENIED_PASS");
  assert.equal(await confirm(page,afterExpected,{...afterConfirmation,outcome:"COMMITTED_REPLAY"}),"REPLAY");
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await readExtra(),extraQueued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_AUTHORIZED_RECOVERY_RESTART_MONOTONIC_PASS");

  // Bootstrap recovery from the original generation-one key in a separate
  // disposable browser context; no reuse of another device's enrollment.
  const bootstrapBrowser=await chromium.launch({headless:true});
  try{
    const isolated=await bootstrapBrowser.newContext({serviceWorkers:"block"});
    await isolated.route("**/*",route=>
      new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const bootstrapPage=await isolated.newPage();await bootstrapPage.goto(origin);
    await bootstrapPage.evaluate(async()=>{window.identity=await import("/identity.js");});
    const initialFp=await bootstrapPage.evaluate(async()=>(await window.identity.prepareFirstDeviceKey()).fingerprint);
    const bootstrapScope={requestId:randomUUID(),deviceRowId:randomUUID(),generation:"3"};
    const bootstrapFp=await bootstrapPage.evaluate(async scope=>
      (await window.identity.prepareRotationDeviceKey(scope)).fingerprint,bootstrapScope);
    const bootstrapExpected={recoveryId:randomUUID(),requestId:bootstrapScope.requestId,
      deviceRowId:bootstrapScope.deviceRowId,ownerId:"fixture-owner",previousGeneration:"1",
      previousFingerprint:initialFp,sourceGeneration:"3",fingerprint:bootstrapFp};
    const bootstrapResponse={...bootstrapExpected,generation:"4",version:"TAD-DEVICE-RECOVERY-V1",
      outcome:"COMMITTED_REPLAY"};
    assert.equal(await recover(bootstrapPage,bootstrapExpected,bootstrapResponse),"RECORDED");
    assert.equal(await recover(bootstrapPage,bootstrapExpected,bootstrapResponse),"REPLAY");
    assert.equal(await bootstrapPage.evaluate(async fp=>(await window.identity.loadDeviceKey(fp)).fingerprint,initialFp),initialFp);
    // Lose only the original key in this isolated bootstrap profile.
    // The staged target still exists; a replay must not recreate the old key.
    await bootstrapPage.evaluate(()=>new Promise((resolve,reject)=>{
      const open=indexedDB.open("tad_device_identity_candidate_v1",1);
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result,tx=db.transaction("identity","readwrite");
        tx.objectStore("identity").delete("device-key");
        tx.oncomplete=()=>{db.close();resolve();};
        tx.onabort=()=>{db.close();reject(tx.error);};
      };
    }));
    await assert.rejects(recover(bootstrapPage,bootstrapExpected,bootstrapResponse),/IDENTITY_RECOVERY_KEY_MISSING/);
    assert.equal(await bootstrapPage.evaluate(fp=>window.identity.loadDeviceKey(fp),initialFp),null);
    assert.equal(await bootstrapPage.evaluate(async scope=>
      (await window.identity.readPreparedRotationKey(scope)).fingerprint,bootstrapScope),bootstrapFp);
  }finally{await bootstrapBrowser.close();}
  console.log("TAD_PLAYER_AUTHORIZED_RECOVERY_BOOTSTRAP_PASS");

  // Simulate lost identity in this disposable browser only. Never delete the queue.
  await page.evaluate(() => new Promise((resolve,reject) => {
    const r = indexedDB.deleteDatabase("tad_device_identity_candidate_v1");
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error("Identity fixture deletion blocked"));
  }));
  assert.equal(await page.evaluate(f => window.identity.loadDeviceKey(f),enrolled.fingerprint),null);
  assert.equal(await page.evaluate(f => window.identity.loadDeviceKey(f),enrolled.fingerprint),null);
  assert.deepEqual(await page.evaluate(() => window.readQueue()),before);
  assert.equal(await page.evaluate(scope=>window.identity.readPreparedRotationKey(scope),rotation),null);
  assert.equal(await page.evaluate(({scope,fp})=>window.identity.loadRotationDeviceKey(scope,fp),{scope:rotation,fp:staged.fingerprint}),null);
  assert.deepEqual(await readQueues(),queued);
  await assert.rejects(confirm(page),/IDENTITY_CONFIRMATION_KEY_MISSING/);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  await assert.rejects(recover(page),/IDENTITY_RECOVERY_CONFLICT/);
  assert.deepEqual(await readExtra(),extraQueued);
  assert.deepEqual(await readQueues(),queued);
  assert.deepEqual(await page.evaluate(()=>window.readQueue()),before);
  console.log("TAD_PLAYER_AUTHORIZED_RECOVERY_KEY_LOSS_PASS");
  console.log("TAD_PLAYER_ROTATION_CONFIRMATION_KEY_LOSS_PASS");
  console.log("TAD_PLAYER_ROTATION_KEY_LOSS_QUEUE_RETAINED_PASS");
  console.log("TAD_PLAYER_DEVICE_KEY_PERSISTENCE_PASS");
}
main().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(async () => {
  try { if (context) await context.close(); }
  finally { server.close(); rmSync(profile,{recursive:true,force:true}); }
});
