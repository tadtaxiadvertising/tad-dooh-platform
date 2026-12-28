"use strict";
// Called only by the disposable enrolled-key bridge, never by a runtime route.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {createServer}=require("node:http");
const {createRequire}=require("node:module");
const {randomUUID,randomBytes,createHash,generateKeyPairSync}=require("node:crypto");
const jwt=require("jsonwebtoken");
const {PlaybackDeviceCredentialCandidate}=require("../src/modules/telemetry/playback-device-credential.candidate.ts");
const {PlaybackCredentialGrantCandidate,playbackCredentialChallengeBytes}=require("../src/modules/telemetry/playback-credential-grant.candidate.ts");
const {execFileSync}=require("node:child_process");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");

module.exports=async function rehearse({first,second,sql,root,container,actor,entity,driver,rotatingReceiver,firstKeyChallengeBytes,possessionChallengeBytes}){
  assert.equal(sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text"),"tad_device_credential_fixture:true");
  const {chromium}=createRequire(path.join(root,"apps/driver/package.json"))("playwright");
  const ts=require("typescript");
  const modules=new Map();
  for(const name of ["device-key-storage.candidate","playback-individual-storage.candidate","playback-individual-delivery.candidate","playback-signed-delivery.candidate","playback-queue-storage"]){
    const result=ts.transpileModule(fs.readFileSync(path.join(root,"apps/player/src",name+".ts"),"utf8"),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},reportDiagnostics:true});
    assert.equal(result.diagnostics.length,0);
    modules.set("/"+name,result.outputText);
  }
  const device=randomUUID(),hardware="fixture-http-recovery-"+device,approvalId=randomUUID(),
    request=randomUUID(),challengeId=randomUUID(),recoveryId=randomUUID();
  const scopes=["1","3","4"].map(generation=>({deviceRowId:device,generation,deviceId:hardware}));
  const scope=scopes[2];
  // Ephemeral test issuer; never export its private key or persist a token.
  const issuer="tad-fixture-pop-issuer",audience="tad-fixture-pop-receipts";
  const pair=generateKeyPairSync("rsa",{modulusLength:2048});
  const credentialVerifier=new PlaybackDeviceCredentialCandidate(pair.publicKey,issuer,audience);
  let mode="normal",requests=0,results=[],admissionDenials=0;
  const server=createServer(async(req,res)=>{
    const send=(status,value)=>{
      res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(JSON.stringify(value));
    };
    try{
      if(req.method==="GET"&&req.url==="/"){
        res.writeHead(200,{"Content-Type":"text/html","Cache-Control":"no-store"});res.end("<!doctype html><title>Disposable recovery fixture</title>");return;
      }
      if(req.method==="GET"&&modules.has(req.url)){
        res.writeHead(200,{"Content-Type":"application/javascript","Cache-Control":"no-store"});res.end(modules.get(req.url));return;
      }
      if(req.method!=="POST"||req.url!=="/receipts"){send(404,{error:"NOT_FOUND"});return;}
      requests++;
      const names=["x-pop-device","x-pop-generation","x-pop-issued-ms","x-pop-spki","x-pop-signature","x-device-pop-credential"];
      if(names.some(name=>typeof req.headers[name]!=="string"||
        req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()===name).length!==1)||
        req.headers["content-type"]!=="application/json"||
        !/^[0-9]{1,16}$/.test(req.headers["x-pop-issued-ms"])||
        String(Number(req.headers["x-pop-issued-ms"]))!==req.headers["x-pop-issued-ms"]){
        send(403,{error:"DENIED"});return;
      }
      const proof={deviceRowId:req.headers["x-pop-device"],generation:req.headers["x-pop-generation"],
        issuedAtMs:Number(req.headers["x-pop-issued-ms"]),publicKeySpki:req.headers["x-pop-spki"],signature:req.headers["x-pop-signature"]};
      // Verify a separate purpose-bound credential. The proof and current
      // database binding must independently agree with it.
      const credential=credentialVerifier.verify(req.headers["x-device-pop-credential"]);
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>1024*1024){send(413,{error:"TOO_LARGE"});return;}chunks.push(chunk);}
      const raw=Buffer.concat(chunks),selected=mode;
      const receipt=await rotatingReceiver.receiveAuthenticated(proof,selected==="tamper"?Buffer.concat([raw,Buffer.from(" ")]):raw,credential);
      results.push(receipt);
      if(selected==="drop"){res.destroy();return;}
      send(200,receipt);
    }catch(error){
      // Observe only the exact expected admission denial, not credentials,
      // request contents or arbitrary exception messages.
      if(error.getStatus?.()===403&&error.message==="POP_RECEIPT_AUTHORITY_CHANGED")admissionDenials++;
      if(!res.destroyed&&!res.headersSent)send(error.getStatus?.()||500,{error:"RECEIPT_FAILED"});
      else res.destroy();
    }
  });
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),"tad-recovered-http-"));
  let browser,page;
  try{
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    const origin="http://127.0.0.1:"+server.address().port;
    async function launch(){
      browser=await chromium.launchPersistentContext(profile,{headless:true,serviceWorkers:"block"});
      await browser.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      page=browser.pages()[0]||await browser.newPage();await page.goto(origin);
      await page.evaluate(async()=>{
        window.identity=await import("/device-key-storage.candidate");
        window.storage=await import("/playback-individual-storage.candidate");
        window.delivery=await import("/playback-signed-delivery.candidate");
        window.legacy=await import("/playback-queue-storage");
        window.legacyDb=await new Promise((resolve,reject)=>{
          const r=indexedDB.open("tad_playback_queue",1);
          r.onupgradeneeded=()=>r.result.createObjectStore("events",{keyPath:"id"});
          r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
        });
        window.readLegacy=()=>new Promise((resolve,reject)=>{
          const tx=window.legacyDb.transaction("events","readonly"),r=tx.objectStore("events").getAll();
          tx.oncomplete=()=>resolve(r.result);tx.onabort=()=>reject(tx.error);
        });
      });
    }
    await launch();
    const initialFp=await page.evaluate(async()=>(await window.identity.prepareFirstDeviceKey()).fingerprint);
    const stagedScope={requestId:request,deviceRowId:device,generation:"3"};
    const stagedFp=await page.evaluate(async scope=>(await window.identity.prepareRotationDeviceKey(scope)).fingerprint,stagedScope);
    const sign=async(bytes,fp,staged)=>page.evaluate(async({bytes,fp,staged})=>{
      const key=staged?await window.identity.loadRotationDeviceKey(staged,fp):await window.identity.loadDeviceKey(fp);
      if(!key||key.privateKey.extractable)throw Error("Invalid fixture key");
      const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key.privateKey,Uint8Array.from(bytes));
      const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
      return {spki:encode(key.publicKeySpki),signature:encode(signature)};
    },{bytes:[...bytes],fp,staged});
    const now=Date.now(),enrollment={approvalId,deviceRowId:device,authSubject:actor,driverId:driver,
      nonce:randomBytes(32).toString("base64url"),keyFingerprint:initialFp,issuedAtMs:now,expiresAtMs:now+120000};
    const transcript=hash(firstKeyChallengeBytes(enrollment));
    sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'device'::uuid,:'hardware',:'driver','OPERATIVO',false);
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'device'::uuid,:'driver',:'actor'::uuid,:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material VALUES (:'approval'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{device,hardware,driver,actor,approval:approvalId,fingerprint:initialFp,transcript,expiry:enrollment.expiresAtMs,nonce:enrollment.nonce,issued:now});
    const invoke=(script,input)=>execFileSync(process.execPath,["--experimental-strip-types",path.join(root,"scripts",script),container,"consume"],
      {input:JSON.stringify(input),encoding:"utf8",timeout:30000}).trim();
    assert.equal(invoke("device-first-key-crypto-sql-rehearsal.mjs",{approvalId,nonce:enrollment.nonce,
      ...await sign(firstKeyChallengeBytes(enrollment),initialFp,null)}),"COMMITTED_NEW");
    await first.$executeRaw`UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=${device}::uuid`;
    await first.$executeRaw`UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=${device}::uuid`;
    const stamp=Date.now(),rotation={challengeId,deviceRowId:device,authSubject:actor,driverId:driver,
      generation:"3",nonce:randomBytes(32).toString("base64url"),keyFingerprint:stagedFp,issuedAtMs:stamp,expiresAtMs:stamp+120000};
    const rotationHash=hash(possessionChallengeBytes(rotation));
    sql(`
BEGIN;
INSERT INTO public.fixture_rotation_approval VALUES
 (:'request'::uuid,:'device'::uuid,:'driver',:'actor',:'transcript',3,to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_possession_challenge(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
VALUES (:'challenge'::uuid,:'request'::uuid,:'nonce_hash',:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_rotation_challenge_material(challenge_id,nonce,issued_at_ms)
VALUES (:'challenge'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{request,device,driver,actor,transcript:rotationHash,expiry:rotation.expiresAtMs,challenge:challengeId,
      nonce_hash:hash(Buffer.from(rotation.nonce,"base64url")),fingerprint:stagedFp,nonce:rotation.nonce,issued:stamp});
    assert.equal(invoke("device-possession-crypto-sql-rehearsal.mjs",{challengeId,nonce:rotation.nonce,
      ...await sign(possessionChallengeBytes(rotation),stagedFp,stagedScope)}),"COMMITTED_NEW");
    await first.$executeRaw`INSERT INTO public.fixture_device_recovery_approval
      (recovery_id,device_row_id,owner_id,actor_subject,actor_entity,previous_generation,previous_fingerprint,
       source_generation,rotation_request,target_generation,target_fingerprint,expires_at)
      VALUES (${recoveryId}::uuid,${device}::uuid,${driver},${actor}::uuid,${entity}::uuid,1,${initialFp},3,
        ${request}::uuid,4,${stagedFp},clock_timestamp()+interval '2 minutes')`;
    assert.deepEqual(await first.$queryRaw`SELECT public.fixture_complete_device_recovery(
      ${recoveryId}::uuid,${actor}::uuid,${entity}::uuid,${device}::uuid,${driver}) AS status`,[{status:"COMMITTED_NEW"}]);
    const projected=await second.$queryRaw`SELECT version,outcome,recovery_id AS "recoveryId",rotation_request AS "requestId",
      device_row_id AS "deviceRowId",owner_id AS "ownerId",previous_generation AS "previousGeneration",
      previous_fingerprint AS "previousFingerprint",source_generation AS "sourceGeneration",generation,fingerprint
      FROM public.fixture_read_device_recovery(${recoveryId}::uuid,${actor}::uuid,${entity}::uuid,${device}::uuid,${driver})`;
    const expected={recoveryId,requestId:request,deviceRowId:device,ownerId:driver,previousGeneration:"1",
      previousFingerprint:initialFp,sourceGeneration:"3",fingerprint:stagedFp};
    assert.deepEqual(projected,[{...expected,version:"TAD-DEVICE-RECOVERY-V1",outcome:"COMMITTED_REPLAY",generation:"4"}]);
    assert.equal(await page.evaluate(({expected,response})=>window.identity.recordDeviceRecoveryCandidate(expected,response),
      {expected,response:projected[0]}),"RECORDED");
    const identity={requestId:request,deviceRowId:device,ownerId:driver,sourceGeneration:"3",fingerprint:stagedFp,recoveryId};

    // SQL contract only: the following calls model trusted verifier output.
    // No JWT is minted from a grant until purpose-specific proof integration.
    sql(fs.readFileSync(path.join(root,"apps/api/prisma/candidates/device-pop-credential-grant.contract.sql"),"utf8"));
    const issueGrant=(client,id,dev=device,nonce=randomBytes(32).toString("base64url"))=>
      client.$queryRaw`SELECT public.fixture_issue_pop_credential_challenge(${id}::uuid,${dev}::uuid,${nonce}) AS status`;
    const grantChallenge=async(client,id)=>{
      const rows=await client.$queryRaw`SELECT challenge_id AS "challengeId",device_row_id AS "deviceRowId",
        device_id AS "deviceId",driver_id AS "driverId",generation::text AS generation,fingerprint,nonce,
        issued_at_ms AS "issuedAtMs",expires_at_ms AS "expiresAtMs"
        FROM public.fixture_pop_credential_challenge WHERE challenge_id=${id}::uuid`;
      assert.equal(rows.length,1);return rows[0];
    };
    const consumeGrant=(client,c)=>client.$queryRaw`SELECT public.fixture_consume_pop_credential_challenge(
      ${c.challengeId}::uuid,${c.deviceRowId}::uuid,${c.deviceId},${c.driverId},${BigInt(c.generation)}::bigint,
      ${c.fingerprint},${c.nonce},${c.issuedAtMs}::bigint,${c.expiresAtMs}::bigint) AS status`;
    const grantCount=id=>sql("SELECT count(*) FROM public.fixture_pop_credential_grant WHERE challenge_id=:'id'::uuid",{id});
    const deniedGrant=[{status:"DENIED"}],createdGrant=[{status:"CHALLENGE_CREATED"}];
    const grantId=randomUUID();
    assert.deepEqual(await issueGrant(first,grantId,randomUUID()),deniedGrant);
    assert.deepEqual(await issueGrant(first,grantId,device,"invalid"),deniedGrant);
    assert.deepEqual(await issueGrant(first,grantId),createdGrant);
    const grant=await grantChallenge(second,grantId);
    assert.equal(grant.deviceRowId,device);assert.equal(grant.deviceId,hardware);
    assert.equal(grant.driverId,driver);assert.equal(grant.generation,"4");
    assert.equal(grant.fingerprint,stagedFp);
    assert.equal(grant.expiresAtMs-grant.issuedAtMs,60000n);
    assert.deepEqual(await issueGrant(first,grantId),deniedGrant);
    assert.deepEqual(await issueGrant(first,randomUUID(),device,grant.nonce),deniedGrant);
    for(const wrong of [{challengeId:randomUUID()},{deviceRowId:randomUUID()},{deviceId:"wrong"},
      {driverId:"fixture-driver-b"},{generation:"3"},{fingerprint:initialFp},
      {nonce:randomBytes(32).toString("base64url")},{issuedAtMs:grant.issuedAtMs+1n},{expiresAtMs:grant.expiresAtMs+1n}]){
      assert.deepEqual(await consumeGrant(second,{...grant,...wrong}),deniedGrant);
    }
    assert.equal(grantCount(grantId),"0");
    await assert.rejects(first.$transaction(async tx=>{
      assert.deepEqual(await consumeGrant(tx,grant),[{status:"COMMITTED_NEW"}]);
      assert.equal(grantCount(grantId),"0","Uncommitted grant must not be visible");
      throw new Error("fixture-pop-grant-rollback");
    },{timeout:15000}),/fixture-pop-grant-rollback/);
    assert.equal(grantCount(grantId),"0");
    const outcomes=await Promise.all([consumeGrant(first,grant),consumeGrant(second,grant)]);
    assert.deepEqual(outcomes.map(r=>r[0].status).sort(),["COMMITTED_NEW","DENIED"]);
    assert.equal(grantCount(grantId),"1");
    assert.deepEqual(await consumeGrant(second,grant),deniedGrant);
    const renewalId=randomUUID();
    assert.deepEqual(await issueGrant(first,renewalId),createdGrant);
    const renewal=await grantChallenge(second,renewalId);
    assert.deepEqual(await consumeGrant(second,renewal),[{status:"COMMITTED_NEW"}]);
    assert.equal(grantCount(renewalId),"1");
    // An independently seeded expired challenge models passage of time without
    // weakening immutability or waiting a full minute.
    const expiredId=randomUUID();
    await first.$executeRaw`INSERT INTO public.fixture_pop_credential_challenge
      (challenge_id,device_row_id,device_id,driver_id,generation,fingerprint,nonce,issued_at_ms,expires_at_ms)
      VALUES (${expiredId}::uuid,${device}::uuid,${hardware},${driver},4,${stagedFp},
        ${randomBytes(32).toString("base64url")},${grant.issuedAtMs-120000n}::bigint,${grant.issuedAtMs-60000n}::bigint)`;
    assert.deepEqual(await consumeGrant(second,await grantChallenge(second,expiredId)),deniedGrant);
    assert.equal(grantCount(expiredId),"0");
    const staleGrantId=randomUUID();
    assert.deepEqual(await issueGrant(first,staleGrantId),createdGrant);
    const staleGrant=await grantChallenge(second,staleGrantId);
    await assert.rejects(first.$executeRaw`UPDATE public.fixture_pop_credential_challenge
      SET nonce=${randomBytes(32).toString("base64url")} WHERE challenge_id=${grantId}::uuid`);
    await assert.rejects(first.$executeRaw`DELETE FROM public.fixture_pop_credential_grant WHERE challenge_id=${grantId}::uuid`);
    assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) AS p(privilege) WHERE has_table_privilege(r.name,'public.fixture_pop_credential_challenge',p.privilege) OR has_table_privilege(r.name,'public.fixture_pop_credential_grant',p.privilege) OR has_function_privilege(r.name,'public.fixture_issue_pop_credential_challenge(uuid,uuid,text)','EXECUTE') OR has_function_privilege(r.name,'public.fixture_consume_pop_credential_challenge(uuid,uuid,text,text,bigint,text,text,bigint,bigint)','EXECUTE')"),"0");
    assert.equal(sql("SELECT count(*) FROM public.playback_event_receipts WHERE device_row_id=:'id'::uuid",{id:device}),"0");
    console.log("TAD_POP_CREDENTIAL_GRANT_ATOMIC_SINGLE_USE_PASS");

    const grantVerifier=new PlaybackCredentialGrantCandidate(second);
    const concurrentVerifier=new PlaybackCredentialGrantCandidate(first);
    const asWire=c=>({...c,issuedAtMs:Number(c.issuedAtMs),expiresAtMs:Number(c.expiresAtMs)});
    // Independently assemble the exact purpose-bound transcript in Chromium.
    // Load the confirmed key, never the first or a merely staged key.
    const signGrant=(c,purpose="TAD-POP-CREDENTIAL-GRANT-V1")=>page.evaluate(async({c,purpose,identity})=>{
      const key=await window.identity.loadConfirmedRotationDeviceKey(identity);
      if(key.privateKey.extractable)throw Error("Unexpected extractable fixture key");
      const bytes=new TextEncoder().encode(JSON.stringify([purpose,c.challengeId,c.deviceRowId,
        c.deviceId,c.driverId,c.generation,c.fingerprint,c.nonce,c.issuedAtMs,c.expiresAtMs]));
      const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key.privateKey,bytes);
      const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
      return {challengeId:c.challengeId,spki:encode(key.publicKeySpki),signature:encode(signature)};
    },{c:asWire(c),purpose,identity});
    const freshGrant=async()=>{
      const id=randomUUID();
      assert.deepEqual(await issueGrant(first,id),createdGrant);
      return grantChallenge(second,id);
    };
    const proofGrant=await freshGrant(),otherGrant=await freshGrant();
    const proof=await signGrant(proofGrant);
    assert.equal(grantCount(proofGrant.challengeId),"0");
    const oldProof=await sign(playbackCredentialChallengeBytes(asWire(proofGrant)),initialFp,null);
    const wrongPurpose=await signGrant(proofGrant,"TAD-DEVICE-POSSESSION-V1");
    const wrongReceiptPurpose=await signGrant(proofGrant,"TAD-POP-SIGNED-RECEIPT-V1");
    for(const invalid of [null,[],{}, {...proof,extra:true},
      {...proof,challengeId:randomUUID()},{...proof,challengeId:otherGrant.challengeId},
      {...proof,spki:oldProof.spki,signature:oldProof.signature},
      {...proof,signature:proof.signature+"="},{...proof,spki:proof.spki+"="},
      {...proof,signature:(proof.signature[0]==="A"?"B":"A")+proof.signature.slice(1)},
      wrongPurpose,wrongReceiptPurpose]){
      assert.equal(await grantVerifier.consume(invalid),"DENIED");
      assert.equal(grantCount(proofGrant.challengeId),"0");
      assert.equal(grantCount(otherGrant.challengeId),"0");
    }
    for(const altered of [{deviceRowId:randomUUID()},{deviceId:"wrong"},{driverId:"wrong"},
      {generation:"3"},{fingerprint:initialFp},{nonce:randomBytes(32).toString("base64url")},
      {issuedAtMs:proofGrant.issuedAtMs-1n},{expiresAtMs:proofGrant.expiresAtMs+1n}]){
      assert.equal(await grantVerifier.consume(await signGrant({...proofGrant,...altered})),"DENIED");
      assert.equal(grantCount(proofGrant.challengeId),"0");
    }
    const expiredProof=await signGrant(await grantChallenge(second,expiredId));
    assert.equal(await grantVerifier.consume(expiredProof),"DENIED");
    assert.equal(grantCount(expiredId),"0");
    await assert.rejects(first.$transaction(async tx=>{
      const verifier=new PlaybackCredentialGrantCandidate(tx);
      assert.equal(await verifier.consume(proof),"COMMITTED_NEW");
      assert.equal(grantCount(proofGrant.challengeId),"0");
      throw new Error("fixture-verified-pop-grant-rollback");
    },{timeout:15000}),/fixture-verified-pop-grant-rollback/);
    assert.equal(grantCount(proofGrant.challengeId),"0");
    assert.deepEqual((await Promise.all([grantVerifier.consume(proof),concurrentVerifier.consume(proof)])).sort(),
      ["COMMITTED_NEW","DENIED"]);
    assert.equal(grantCount(proofGrant.challengeId),"1");
    assert.equal(await grantVerifier.consume(proof),"DENIED");
    // A lost answer cannot replay a grant; fresh proof for a new challenge
    // is required. No JWT is issued and no bearer material is persisted.
    assert.equal(await grantVerifier.consume(await signGrant(otherGrant)),"COMMITTED_NEW");
    assert.equal(grantCount(otherGrant.challengeId),"1");
    const staleGrantProof=await signGrant(staleGrant);
    assert.equal(grantCount(staleGrantId),"0");
    assert.equal(sql("SELECT count(*) FROM public.playback_event_receipts WHERE device_row_id=:'id'::uuid",{id:device}),"0");
    console.log("TAD_POP_CREDENTIAL_GRANT_CRYPTO_ATOMIC_SINGLE_USE_PASS");

    const capture=scope=>page.evaluate(async scope=>{
      const event=window.storage.prepareIndividualPlayback(scope,{videoId:"fixture-recovered-http",eventType:"END",occurredAtMs:1700000000123,lat:null,lng:null});
      await window.storage.persistIndividualPlayback(event);return event;
    },scope);
    const read=()=>page.evaluate(scopes=>Promise.all(scopes.map(s=>window.storage.readIndividualPlayback(s,200))),scopes);
    const count=()=>sql("SELECT count(*) FROM public.playback_event_receipts WHERE device_row_id=:'id'::uuid",{id:device});
    await page.evaluate(async()=>{
      const event={device_id:"fixture-legacy",video_id:"fixture-video",timestamp:1700000000123,event_type:"play_confirm"};
      await window.legacy.persistPlaybackEvent(window.legacyDb,"events",event,event.device_id);
    });
    const legacy=await page.evaluate(()=>window.readLegacy());
    for(const s of scopes)await capture(s);
    await capture(scope);
    const pending=await read();
    assert.deepEqual(pending.map(rows=>rows.length),[1,1,2]);
    const mint=(overrides={},options={})=>{
      const now=Math.floor(Date.now()/1000);
      const claims={type:"DEVICE_POP_AUTH_V1",sub:device,deviceId:hardware,driverId:driver,
        generation:"4",fingerprint:stagedFp,iss:issuer,aud:audience,iat:now,exp:now+300,
        ...overrides};
      for(const k of Object.keys(claims))if(claims[k]===undefined)delete claims[k];
      return jwt.sign(claims,pair.privateKey,{algorithm:"RS256",...options});
    };
    let token=mint();
    const flush=(alter=false,credential=token)=>page.evaluate(({scope,identity,alter,credential})=>
      window.delivery.flushConfirmedSignedIndividualPlayback(scope,identity,(proof,body)=>fetch("/receipts",{
        method:"POST",headers:{"Content-Type":"application/json","X-Device-Pop-Credential":credential,"X-Pop-Device":proof.deviceRowId,
          "X-Pop-Generation":proof.generation,"X-Pop-Issued-Ms":String(proof.issuedAtMs),
          "X-Pop-Spki":proof.publicKeySpki,"X-Pop-Signature":alter?(proof.signature[0]==="A"?"B":"A")+proof.signature.slice(1):proof.signature},
        body,credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)
      }),200),{scope,identity,alter,credential});
    const nowSeconds=Math.floor(Date.now()/1000);
    const invalidTokens=["","invalid",mint({type:"OFFLINE_LICENSE"}),mint({type:"DEVICE_AUTH"}),
      mint({iss:"wrong"}),mint({aud:"wrong"}),mint({aud:[audience,"other"]}),mint({sub:randomUUID()}),
      mint({deviceId:"wrong"}),mint({driverId:"fixture-driver-b"}),mint({generation:"3"}),
      mint({generation:4}),mint({generation:"04"}),mint({fingerprint:initialFp}),
      mint({iat:nowSeconds-301,exp:nowSeconds-1}),mint({iat:nowSeconds+10,exp:nowSeconds+30}),
      mint({exp:nowSeconds+3600}),mint({exp:undefined}),mint({iat:undefined},{noTimestamp:true}),
      jwt.sign({type:"DEVICE_POP_AUTH_V1"},randomBytes(32),{algorithm:"HS256"})];
    for(const invalid of invalidTokens){
      await assert.rejects(flush(false,invalid),/POP_RECEIPT_HTTP_INVALID/);
      assert.equal(await count(),"0");assert.deepEqual(await read(),pending);
    }
    assert.equal(results.length,0);
    console.log("TAD_PLAYER_RECOVERED_HTTP_CREDENTIAL_DENIAL_PASS");
    await assert.rejects(flush(true),/POP_RECEIPT_HTTP_INVALID/);
    mode="tamper";await assert.rejects(flush(),/POP_RECEIPT_HTTP_INVALID/);
    assert.equal(await count(),"0");assert.deepEqual(await read(),pending);
    mode="drop";await assert.rejects(flush());
    assert.equal(await count(),"2");assert.deepEqual(await read(),pending);
    assert.ok(results.length>=1);
    for(const [i,result] of results.entries()){
      assert.deepEqual(result.receipts.map(r=>r.status),Array(2).fill(i===0?"RECEIVED_NEW":"RECEIVED_REPLAY"));
      assert.deepEqual(result.receipts.map(r=>r.event),pending[2]);
    }
    await browser.close();browser=undefined;await launch();
    assert.deepEqual(await read(),pending);
    token=mint();
    mode="normal";assert.deepEqual(await flush(),{attempted:2,removed:2});
    assert.deepEqual(results.at(-1).receipts.map(r=>r.status),["RECEIVED_REPLAY","RECEIVED_REPLAY"]);
    assert.equal(await count(),"2");assert.deepEqual(await read(),[pending[0],pending[1],[]]);
    assert.deepEqual(await page.evaluate(()=>window.readLegacy()),legacy);
    console.log("TAD_PLAYER_RECOVERED_HTTP_LOST_RESPONSE_RESTART_PASS");
    // A credential can be valid at the HTTP boundary and expire while
    // the real receipt transaction waits on either authority lock. Require
    // observable PostgreSQL contention before expiry, not a timed guess.
    const waitingEvent=await capture(scope);
    const waitingQueues=[pending[0],pending[1],[waitingEvent]];
    for(const lock of ["device","authority"]){
      let locked,release;
      const ready=new Promise(resolve=>{locked=resolve;});
      const gate=new Promise(resolve=>{release=resolve;});
      const holder=first.$transaction(async tx=>{
        const rows=lock==="device"
          ?await tx.$queryRaw`SELECT id FROM public.devices WHERE id=${device}::uuid FOR UPDATE`
          :await tx.$queryRaw`SELECT device_row_id AS id FROM public.device_credential_authority WHERE device_row_id=${device}::uuid FOR UPDATE`;
        assert.deepEqual(rows,[{id:device}]);
        const [{pid}]=await tx.$queryRaw`SELECT pg_backend_pid()::int AS pid`;
        locked(pid);
        await gate;
      },{timeout:15000}).then(()=>({ok:true}),error=>({error}));
      let attempt,observed=false;
      const beforeDenials=admissionDenials,beforeResults=results.length;
      try{
        const pid=await Promise.race([ready,holder.then(outcome=>{
          throw outcome.error||new Error("Unexpected early holder completion");
        })]);
        // Stay within the default 5s Prisma receipt transaction deadline.
        // Mint only after the lock is acquired and never increase timeouts.
        const iat=Math.floor(Date.now()/1000),exp=iat+4;
        const short=mint({iat,exp});
        assert.equal(credentialVerifier.verify(short).expiresAtMs,exp*1000);
        attempt=flush(false,short).then(value=>({value}),error=>({error}));
        const relation=lock==="device"?"public.devices":"public.device_credential_authority";
        while(Date.now()<exp*1000){
          // Independent socket session observes the exact blocked statement,
          // and its blocking PID, not just a generic connection wait.
          const matches=sql(`SELECT count(*) FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event_type='Lock'
              AND :'holder'::int=ANY(pg_blocking_pids(pid))
              AND position(:'relation' in query)>0 AND position('FOR SHARE' in query)>0`,
            {holder:pid,relation});
          if(matches==="1"&&Date.now()<exp*1000){observed=true;break;}
          await new Promise(resolve=>setTimeout(resolve,30));
        }
        assert.ok(observed,"Expected receipt lock contention before credential expiry: "+lock);
        assert.equal(await count(),"2");
        assert.deepEqual(await read(),waitingQueues);
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,exp*1000-Date.now()+40)));
        assert.ok(Date.now()>=exp*1000);
      }finally{
        release();
        // Always settle both transactions, including assertion failures.
        const outcome=await holder;
        if(attempt)await attempt;
        if(outcome.error)throw outcome.error;
      }
      const rejected=await attempt;
      assert.match(rejected.error?.message||"",/POP_RECEIPT_HTTP_INVALID/);
      assert.equal(admissionDenials,beforeDenials+1,"Expected exact transactional expiry denial");
      assert.equal(results.length,beforeResults);
      assert.equal(await count(),"2");
      assert.deepEqual(await read(),waitingQueues);
      assert.deepEqual(await page.evaluate(()=>window.readLegacy()),legacy);
      assert.deepEqual(await second.$queryRaw`SELECT generation::text AS generation,
        revoked_at IS NOT NULL AS revoked FROM public.device_credential_authority WHERE device_row_id=${device}::uuid`,
        [{generation:"4",revoked:false}]);
      console.log("TAD_PLAYER_RECOVERED_HTTP_CREDENTIAL_"+lock.toUpperCase()+"_LOCK_EXPIRY_DENIED_PASS");
    }
    // Fresh independently minted credential may deliver the identical event.
    token=mint();
    assert.deepEqual(await flush(),{attempted:1,removed:1});
    assert.deepEqual(results.at(-1).receipts,[{status:"RECEIVED_NEW",event:waitingEvent}]);
    assert.equal(await count(),"3");
    assert.deepEqual(await read(),[pending[0],pending[1],[]]);
    console.log("TAD_PLAYER_RECOVERED_HTTP_CREDENTIAL_EXPIRY_RETRY_PASS");
    const late=await capture(scope);
    token=mint();
    await first.$executeRaw`UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=${device}::uuid`;
    assert.deepEqual(await consumeGrant(second,staleGrant),deniedGrant);
    assert.equal(await grantVerifier.consume(staleGrantProof),"DENIED");
    console.log("TAD_POP_CREDENTIAL_GRANT_CRYPTO_REVOKED_DENIED_PASS");
    assert.deepEqual(await issueGrant(first,randomUUID()),deniedGrant);
    assert.equal(grantCount(staleGrantId),"0");
    console.log("TAD_POP_CREDENTIAL_GRANT_REVOKED_AUTHORITY_DENIED_PASS");
    const before=requests;
    await assert.rejects(flush(),/POP_RECEIPT_HTTP_INVALID/);
    assert.ok(requests>before,"Stale local pointer must reach server fence");
    assert.equal(await count(),"3");
    assert.deepEqual(await read(),[pending[0],pending[1],[late]]);
    assert.deepEqual(await page.evaluate(()=>window.readLegacy()),legacy);
    assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
    console.log("TAD_PLAYER_RECOVERED_HTTP_REVOKED_AUTHORITY_DENIED_PASS");
  }finally{
    try{if(browser)await browser.close();}
    finally{
      await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
      fs.rmSync(profile,{recursive:true,force:true});
    }
  }
};
