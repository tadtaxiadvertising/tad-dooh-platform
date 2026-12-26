"use strict";
// Actual TelemetryService + generated Prisma against socket-only synthetic PG.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const exec = promisify(execFile);
const db = "tad_pop_authority_fixture";
const container = "tad-pop-authority-" + randomUUID();
const api = path.resolve(__dirname,"..");
function docker(args,timeout=20000) {
  return exec("docker",["--host","unix:///var/run/docker.sock",...args],{timeout});
}
async function sql(statement) {
  const result=await docker(["exec",container,"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",db,"-c",statement]);
  return result.stdout.trim();
}
function gate() {
  let release;
  const ready=new Promise(resolve=>{release=resolve;});
  return {ready,release};
}
async function awaitLock(fragment) {
  for(let i=0;i<30;i++) {
    if(await sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%"+fragment+"%'") === "1") return;
    await delay(75);
  }
  throw new Error("Expected PostgreSQL lock wait not observed");
}
async function main() {
  assert.deepEqual(process.argv.slice(2),["--isolated-docker"]);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"tad-pop-authority-"));
  const socket=path.join(dir,"sock");
  fs.mkdirSync(socket);
  const clients=[];
  try {
    await docker(["run","--rm","--detach","--network","none","--name",container,
      "--mount","type=bind,source="+socket+",target=/var/run/postgresql",
      "-e","POSTGRES_HOST_AUTH_METHOD=trust","-e","POSTGRES_DB="+db,"postgres:16"],180000);
    let ready=false;
    for(let i=0;i<120;i++) {
      try { ready=await sql("SELECT current_database()")===db; if(ready) break; } catch {}
      await delay(250);
    }
    assert.ok(ready,"Disposable PostgreSQL unavailable");
    await sql(`
      CREATE TABLE devices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),device_id text UNIQUE NOT NULL,status_enum_217 text NOT NULL,auth_token text);
      CREATE TABLE campaigns(id uuid PRIMARY KEY,active boolean NOT NULL,status text NOT NULL);
      CREATE TABLE videos(id text PRIMARY KEY,campaign_id uuid NOT NULL REFERENCES campaigns(id));
      CREATE TABLE playback_events(id uuid PRIMARY KEY,device_id text NOT NULL,event_type text NOT NULL,video_id text NOT NULL,lat double precision,lng double precision,timestamp timestamp NOT NULL,is_simulated boolean NOT NULL,verified boolean NOT NULL,UNIQUE(device_id,video_id,timestamp));
      INSERT INTO devices(device_id,status_enum_217,auth_token) VALUES ('fixture-tablet','OPERATIVO','fixture-key');
      INSERT INTO campaigns VALUES ('00000000-0000-4000-8000-000000000001',true,'ACTIVE');
      INSERT INTO videos VALUES ('fixture-video','00000000-0000-4000-8000-000000000001');
    `);
    const url=new URL("postgresql://postgres@localhost/"+db);
    url.searchParams.set("host",socket);
    url.searchParams.set("connection_limit","2");
    url.searchParams.set("sslmode","disable");
    const {PrismaClient}=require("@prisma/client");
    clients.push(new PrismaClient({datasources:{db:{url:url.href}}}));
    clients.push(new PrismaClient({datasources:{db:{url:url.href}}}));
    const [first,second]=clients;
    assert.deepEqual(await first.$queryRaw`SELECT current_database() AS db, inet_server_addr() IS NULL AS socket`,[{db,socket:true}]);
    assert.deepEqual(await second.$queryRaw`SELECT current_database() AS db, inet_server_addr() IS NULL AS socket`,[{db,socket:true}]);
    require("reflect-metadata");
    require("ts-node").register({transpileOnly:true,project:path.join(api,"tsconfig.json")});
    const {TelemetryService}=require("../src/modules/telemetry/telemetry.service.ts");
    const service=new TelemetryService(second);
    const event={deviceId:"fixture-tablet",videoId:"fixture-video",eventType:"END",clientTimestamp:"2026-11-19T17:00:35.000Z",verified:true};
    const denied=err=>err?.message==="PLAYBACK_AUTHORITY_CHANGED";
    async function revocationFirst(change,restore,fragment,invoke) {
      const locked=gate(),commit=gate();
      const writer=first.$transaction(async tx=>{
        await tx.$executeRawUnsafe(change);
        locked.release();
        await commit.ready;
      },{timeout:15000});
      await locked.ready;
      const outcome=invoke().then(value=>({value}),error=>({error}));
      try {await awaitLock(fragment);} finally {commit.release();}
      await writer;
      assert.ok(denied((await outcome).error),"Changed authority must reject after lock wait");
      assert.equal(await sql("SELECT count(*) FROM playback_events"),"0");
      await sql(restore);
    }
    await revocationFirst(
      "UPDATE devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-tablet'",
      "UPDATE devices SET status_enum_217='OPERATIVO' WHERE device_id='fixture-tablet'",
      "FOR SHARE",()=>service.recordPlayback(event,"fixture-key"));
    await revocationFirst(
      "UPDATE devices SET auth_token='rotated-fixture-key' WHERE device_id='fixture-tablet'",
      "UPDATE devices SET auth_token='fixture-key' WHERE device_id='fixture-tablet'",
      "FOR SHARE",()=>service.recordPlaybackBatch([event],"fixture-key"));
    await revocationFirst(
      "UPDATE campaigns SET active=false",
      "UPDATE campaigns SET active=true",
      "FOR SHARE OF v, c",()=>service.recordPlaybackBatch([event],"fixture-key"));
    // Hold the actual transaction after canonical insert, before commit.
    const written=gate(),commit=gate();
    const gated={ $transaction:callback=>second.$transaction(async tx=>{
      const result=await callback(tx);
      written.release();
      await commit.ready;
      return result;
    },{timeout:15000}) };
    const pending=new TelemetryService(gated).recordPlaybackBatch([event],"fixture-key");
    const observed=pending.then(value=>({value}),error=>({error}));
    await Promise.race([written.ready,observed.then(result=>{throw result.error??new Error("Unexpected early ACK");})]);
    const revoke=first.$executeRaw`UPDATE devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-tablet'`;
    const revokeOutcome=Promise.resolve(revoke).then(value=>({value}),error=>({error}));
    try {
      await awaitLock("UPDATE devices SET status_enum_217");
      assert.equal(await sql("SELECT count(*) FROM playback_events"),"0");
    } finally {commit.release();}
    assert.deepEqual((await observed).value,{processed:1,rejected:0});
    assert.equal((await revokeOutcome).value,1);
    assert.equal(await sql("SELECT count(*) FROM playback_events WHERE verified AND event_type='play_confirm'"),"1");
    await assert.rejects(service.recordPlaybackBatch([event],"fixture-key"),denied);
    assert.equal(await sql("SELECT count(*) FROM playback_events"),"1");
  } finally {
    const disconnected=await Promise.allSettled(clients.map(client=>client.$disconnect()));
    // Let PostgreSQL unlink its own Unix socket before removing the
    // dedicated bind mount. Never recurse through a live socket directory.
    try {
      await docker(["stop","--time","10",container],20000);
    } catch(error) {
      if (!error.stderr?.includes("No such container")) {
        await docker(["rm","-f",container]);
        throw error;
      }
    }
    fs.rmdirSync(socket);
    fs.rmdirSync(dir);
    for(const result of disconnected) {
      if(result.status==="rejected") throw result.reason;
    }
  }
  console.log("TAD_POP_TRANSACTIONAL_ADMISSION_PASS");
}
main().catch(error=>{console.error("Disposable PoP authority contract failed:",error.message);process.exitCode=1;});
