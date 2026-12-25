"use strict";

// Exercise the real FinanceService and generated Prisma client against a disposable
// PostgreSQL database. Never read an ambient DATABASE_URL or external database.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const exec = promisify(execFile);
const api = path.resolve(__dirname, "..");
const schema = path.join(api, "prisma/schema.prisma");
const db = "tad_auth003_reservation_fixture";
const container = "tad-auth003-reservation-" + randomUUID();

function docker(args, timeout = 20000) {
  return exec("docker", ["--host", "unix:///var/run/docker.sock", ...args],
    { timeout, maxBuffer: 4 * 1024 * 1024 });
}

async function sql(statement) {
  const result = await docker(["exec", container, "psql", "-X", "-qAt",
    "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db, "-c", statement]);
  return result.stdout.trim();
}

async function waitReady() {
  const deadline = Date.now() + 60000;
  do {
    try {
      if (await sql("SELECT current_database() || ':' || current_setting('listen_addresses')") === db + ":*") return;
    } catch { /* PostgreSQL is still initializing. */ }
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error("Fixture PostgreSQL did not become ready");
}

function selectFixtureDDL(full) {
  const statements = full.split(";").map(part =>
    part.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").trim()
  ).filter(Boolean);
  const tables = ["drivers", "payroll_payments", "financial_transactions", "wallets", "idempotency_keys", "users", "advertisers", "campaigns"];
  const selected = [];
  for (const type of ['CREATE TYPE "SystemStatus" AS ENUM', 'CREATE TYPE "Currency" AS ENUM']) {
    const matches = statements.filter(statement => statement.startsWith(type));
    assert.equal(matches.length, 1, "Missing generated enum " + type);
    selected.push(matches[0]);
  }
  for (const table of tables) {
    const matches = statements.filter(statement => statement.startsWith('CREATE TABLE "' + table + '" ('));
    assert.equal(matches.length, 1, "Missing generated table " + table);
    selected.push(matches[0]);
  }
  for (const statement of statements) {
    const index = statement.match(/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([^"]+)"/);
    if (index && tables.includes(index[1])) selected.push(statement);
    const fk = statement.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT .* REFERENCES "([^"]+)"/);
    if (fk && tables.includes(fk[1]) && tables.includes(fk[2])) selected.push(statement);
  }
  assert.ok(selected.some(s => s.startsWith("CREATE UNIQUE INDEX") &&
    s.includes(' ON "payroll_payments"("driver_id", "month", "year")')),
  "Missing generated payroll period unique constraint");
  assert.ok(selected.some(s => s.startsWith("CREATE UNIQUE INDEX") &&
    s.includes(' ON "wallets"("driver_id_text_217")')),
  "Missing generated wallet driver unique constraint");
  return selected.join(";\n") + ";";
}

async function verify() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-auth003-reservation-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  const clients = [];
  try {
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", container,
      "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql",
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db,
      "postgres:16"], 180000);
    await waitReady();

    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("sslmode", "disable");
    process.env.DATABASE_URL = url.href;
    const { PrismaClient } = require("@prisma/client");
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    const [first, second] = clients;
    await first.$connect();
    const identity = await first.$queryRawUnsafe(
      "SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
    assert.deepEqual(identity, [{ db, socket: true }], "Refusing non-fixture or TCP connection");

    const prismaCli = require.resolve("prisma/build/index.js");
    const diff = await exec(process.execPath, [prismaCli, "migrate", "diff",
      "--from-empty", "--to-schema-datamodel", schema, "--script"],
    { cwd: api, env: { ...process.env, DATABASE_URL: url.href }, timeout: 60000,
      maxBuffer: 4 * 1024 * 1024 });
    await sql(selectFixtureDDL(diff.stdout));
    await sql("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;");
    await sql(fs.readFileSync(path.join(api,"prisma/candidates/auth-subject-registry.sql"),"utf8"));
    const classification = async subject => (await second.$queryRaw`
      SELECT origin, registration_correlation, state, entity_id
      FROM public.auth_subject_registry WHERE auth_subject=CAST(${subject} AS uuid)
    `)[0] || null;

    require("reflect-metadata");
    require("ts-node").register({ transpileOnly: true, project: path.join(api, "tsconfig.json") });
    const { beginDriverProvisioning: begin } =
      require("../src/modules/auth/driver-provisioning-reservation.candidate.ts");
    const bindingKey = Buffer.alloc(32, 17); // Synthetic fixture only.
    const input = () => ({
      attemptId: randomUUID(), phone: "+18095550101",
      fullName: "Synthetic Driver", password: "synthetic-password-123",
      vehicleModel: "Synthetic Vehicle", licensePlate: "FIXTURE-1",
    });
    function fixtureProvider(implementation) {
      const calls = [];
      return { calls, createNeutralIdentity: async data => {
        calls.push({ correlation: data.correlation });
        return implementation ? implementation(data) :
          { kind: "created", correlation: data.correlation, authUserId: randomUUID() };
      } };
    }
    const run = (client, provider, payload) => begin(client, provider, bindingKey, payload);
    const rows = () => second.idempotencyKey.findMany();
    const failures = [];
    async function test(label, fn) {
      try { await fn(); console.log("PASS " + label); }
      catch (error) { failures.push(label); console.error("FAIL " + label + ": " + error.message); }
    }
    await test("one durable reservation, no sensitive form or credentials persisted", async () => {
      const data = input();
      const provider = fixtureProvider();
      assert.deepEqual(await run(first,provider,data),{kind:"awaiting-phone-verification"});
      assert.equal(provider.calls.length,1);
      const receipt = await second.idempotencyKey.findUniqueOrThrow({where:{key:provider.calls[0].correlation}});
      assert.equal(receipt.isLocked,true);
      assert.equal(JSON.parse(receipt.response).state,"AUTH_CREATED");
      const serialized = JSON.stringify(receipt);
      for (const value of [data.attemptId,data.phone,data.fullName,data.password,data.vehicleModel,data.licensePlate]) {
        assert.equal(serialized.includes(value),false);
      }
      assert.deepEqual(await run(second,provider,{...data,fullName:"Changed name"}),{kind:"reconciliation-required"});
      assert.equal(provider.calls.length,1);
      assert.deepEqual(await first.idempotencyKey.findUniqueOrThrow({where:{key:receipt.key}}),receipt);
    });
    await test("concurrent duplicate attempts invoke the provider only once", async () => {
      const data = input(), provider = fixtureProvider();
      const result = await Promise.all([run(first,provider,data),run(second,provider,data)]);
      assert.deepEqual(result.map(x=>x.kind).sort(),["awaiting-phone-verification","reconciliation-required"]);
      assert.equal(provider.calls.length,1);
    });
    await test("provider lost acknowledgement leaves a locked reservation", async () => {
      const data = input(), provider = fixtureProvider(async () => { throw new Error("fixture provider ack lost"); });
      assert.deepEqual(await run(first,provider,data),{kind:"reconciliation-required"});
      const row = await second.idempotencyKey.findUniqueOrThrow({where:{key:provider.calls[0].correlation}});
      assert.equal(row.isLocked,true);
      assert.equal(row.response,null);
      await first.idempotencyKey.update({where:{key:row.key},data:{expiresAt:new Date(0)}});
      assert.deepEqual(await run(second,provider,data),{kind:"reconciliation-required"});
      assert.equal(provider.calls.length,1);
      assert.equal((await second.idempotencyKey.findUniqueOrThrow({where:{key:row.key}})).isLocked,true);
    });
    await test("reservation commit acknowledgement loss does not invoke provider", async () => {
      const data = input(), provider = fixtureProvider();
      const lost = {idempotencyKey:{createMany:async args=>{
        await first.idempotencyKey.createMany(args); throw new Error("fixture reservation ack lost");
      }}};
      assert.deepEqual(await run(lost,provider,data),{kind:"reconciliation-required"});
      assert.deepEqual(await run(second,provider,data),{kind:"reconciliation-required"});
      assert.equal(provider.calls.length,0);
    });
    await test("receipt write failure never repeats provider creation", async () => {
      const data = input(), id = randomUUID();
      const provider = fixtureProvider(async args=>({kind:"created",authUserId:id,correlation:args.correlation}));
      const broken = {
        idempotencyKey: {createMany:args=>first.idempotencyKey.createMany(args)},
        $transaction: (fn,options)=>first.$transaction(tx=>fn(new Proxy(tx,{
          get(target,key){
            if(key==="idempotencyKey") return {findFirst:args=>tx.idempotencyKey.findFirst(args),
              updateMany:async()=>{throw new Error("fixture receipt failure");}};
            const value=Reflect.get(target,key); return typeof value==="function"?value.bind(target):value;
          }
        })),options)
      };
      assert.deepEqual(await run(broken,provider,data),{kind:"reconciliation-required"});
      assert.deepEqual(await run(second,provider,data),{kind:"reconciliation-required"});
      assert.equal(provider.calls.length,1);
      assert.equal((await second.idempotencyKey.findUniqueOrThrow({where:{key:provider.calls[0].correlation}})).response,null);
      assert.equal(await classification(id),null);
    });
    await test("mismatched provider correlation fails closed", async () => {
      const data = input(), provider = fixtureProvider(async()=>({kind:"created",authUserId:randomUUID(),correlation:"wrong"}));
      assert.deepEqual(await run(first,provider,data),{kind:"reconciliation-required"});
      assert.equal((await second.idempotencyKey.findUniqueOrThrow({where:{key:provider.calls[0].correlation}})).response,null);
    });
    await test("invalid input causes no database or provider effect", async () => {
      const before = await rows(), provider = fixtureProvider();
      for (const change of [{attemptId:"invalid"},{phone:"8095550101"},{password:"short"},{vehicleModel:123},{fullName:" "}]) {
        assert.deepEqual(await run(first,provider,{...input(),...change}),{kind:"denied"});
      }
      assert.equal(provider.calls.length,0);
      assert.deepEqual(await rows(),before);
    });
    const { recoverDriverProvisioningReceipt: recover } =
      require("../src/modules/auth/driver-provisioning-recovery.candidate.ts");
    const jwt = require("jsonwebtoken");
    async function uncertain(data = input()) {
      const provider = fixtureProvider(async () => { throw new Error("fixture acknowledgement lost"); });
      assert.deepEqual(await run(first,provider,data),{kind:"reconciliation-required"});
      const correlation = provider.calls[0].correlation;
      const id = randomUUID();
      const user = { id, phone:data.phone.slice(1), phone_confirmed_at:"2026-01-01T00:00:00Z",
        is_anonymous:false, app_metadata:{role:"GUEST",tad_driver_registration:correlation} };
      const token = jwt.sign({sub:id,role:"authenticated",aud:"authenticated",session_id:randomUUID()},
        "fixture-signing-material-not-production",{expiresIn:"5m"});
      const proof = (change = {}) => ({createIsolatedAnonClient:()=>({
        auth:{getUser:async supplied=>{assert.equal(supplied,token);return {data:{user:{...user,...change}},error:null};}}
      })});
      const call = (client,form=data,change={})=>recover(proof(change),client,bindingKey,form,token);
      const receipt = ()=>second.idempotencyKey.findUniqueOrThrow({where:{key:correlation}});
      return {data,provider,correlation,id,user,token,call,receipt,proof};
    }
    await test("AUTH005 confirmed subject recovers lost receipt without unlocking",async()=>{
      const f=await uncertain();
      assert.equal((await f.receipt()).response,null);
      assert.deepEqual(await f.call(first),{kind:"receipt-recovered"});
      const row=await f.receipt();
      assert.deepEqual(JSON.parse(row.response),{state:"AUTH_CREATED",authUserId:f.id});
      assert.equal(row.isLocked,true);
      assert.deepEqual(await f.call(second),{kind:"receipt-recovered"});
      assert.deepEqual(await f.receipt(),row);
      assert.equal(f.provider.calls.length,1);
    });
    await test("AUTH005 concurrent recovery converges on one receipt",async()=>{
      const f=await uncertain();
      assert.deepEqual(await Promise.all([f.call(first),f.call(second)]),
        [{kind:"receipt-recovered"},{kind:"receipt-recovered"}]);
      assert.equal(JSON.parse((await f.receipt()).response).authUserId,f.id);
    });
    await test("AUTH005 changed form or attempt cannot recover a receipt",async()=>{
      const f=await uncertain();
      for(const changed of [{fullName:"Other Name"},{licensePlate:"OTHER"},{attemptId:randomUUID()}]){
        assert.deepEqual(await f.call(first,{...f.data,...changed}),{kind:"denied"});
      }
      assert.equal((await f.receipt()).response,null);
    });
    await test("AUTH005 mismatched or unconfirmed provider proof is denied",async()=>{
      const f=await uncertain();
      for(const changed of [{id:randomUUID()},{phone:"18295550102"},{phone_confirmed_at:null},
        {is_anonymous:true},{app_metadata:{role:"DRIVER",tad_driver_registration:f.correlation}},
        {app_metadata:{role:"GUEST",tad_driver_registration:"wrong"}},
        {app_metadata:{role:"GUEST",tad_driver_registration:f.correlation,entityId:randomUUID()}}]){
        assert.deepEqual(await f.call(first,f.data,changed),{kind:"denied"});
      }
      assert.equal((await f.receipt()).response,null);
    });
    await test("AUTH005 existing receipt for another subject is never replaced",async()=>{
      const f=await uncertain();
      const response=JSON.stringify({state:"AUTH_CREATED",authUserId:randomUUID()});
      await first.idempotencyKey.update({where:{key:f.correlation},data:{response}});
      assert.deepEqual(await f.call(second),{kind:"denied"});
      assert.equal((await f.receipt()).response,response);
    });
    await test("AUTH005 lost receipt commit acknowledgement is recoverable",async()=>{
      const f=await uncertain();
      const lost={$transaction:async (...args)=>{
        await first.$transaction(...args);
        throw new Error("fixture receipt commit acknowledgement lost");
      }};
      assert.deepEqual(await f.call(lost),{kind:"reconciliation-required"});
      assert.deepEqual(await f.call(second),{kind:"receipt-recovered"});
      assert.equal(f.provider.calls.length,1);
      assert.equal((await f.receipt()).isLocked,true);
    });
    assert.equal(await first.driver.count(),0);
    const { finalizeCorrelatedDriverRegistration: finalize } =
      require("../src/modules/auth/driver-correlated-finalizer.candidate.ts");
    async function ready(phone, extra = {}) {
      const f = await uncertain({...input(),phone,...extra});
      assert.deepEqual(await f.call(first),{kind:"receipt-recovered"});
      const finish=(client,form=f.data,change={})=>finalize(f.proof(change),client,bindingKey,form,f.token);
      return {...f,finish};
    }
    await test("AUTH007 committed link preserves declared fields and exact replay",async()=>{
      const f=await ready("+18095550111");
      const result=await f.finish(first);
      assert.equal(result.kind,"linked");
      const driver=await second.driver.findUniqueOrThrow({where:{authUserId:f.id}});
      assert.equal(driver.id,result.driverId);
      assert.equal(driver.fullName,f.data.fullName);
      assert.equal(driver.licensePlate,f.data.licensePlate);
      assert.equal(driver.taxiPlate,null);
      assert.deepEqual(driver.identidadVehicular,{registrationVehicleModel:f.data.vehicleModel});
      assert.equal(driver.password,null);
      assert.equal(driver.contractAccepted,false);
      assert.equal(driver.subscriptionPaid,false);
      const receipt=await f.receipt();
      assert.equal(receipt.isLocked,true);
      assert.deepEqual(JSON.parse(receipt.response),{state:"DRIVER_LINKED",authUserId:f.id,driverId:driver.id});
      assert.deepEqual(await f.finish(second),result);
      assert.deepEqual(await first.driver.findUniqueOrThrow({where:{id:driver.id}}),driver);
      assert.deepEqual(await f.receipt(),receipt);
    });
    await test("AUTH007 concurrent finalization converges on exact same link",async()=>{
      const f=await ready("+18095550112");
      const [a,b]=await Promise.all([f.finish(first),f.finish(second)]);
      assert.equal(a.kind,"linked");
      assert.deepEqual(a,b);
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),1);
      assert.equal(JSON.parse((await f.receipt()).response).driverId,a.driverId);
    });
    await test("AUTH007 denies missing receipt changed form and invalid proof",async()=>{
      const f=await uncertain({...input(),phone:"+18095550113"});
      const finish=(form=f.data,change={})=>finalize(f.proof(change),first,bindingKey,form,f.token);
      assert.deepEqual(await finish(),{kind:"denied"});
      assert.deepEqual(await f.call(first),{kind:"receipt-recovered"});
      for(const change of [{fullName:"Changed"},{vehicleModel:"Changed"},{licensePlate:"Changed"},{attemptId:randomUUID()}]){
        assert.deepEqual(await finish({...f.data,...change}),{kind:"denied"});
      }
      for(const change of [{phone_confirmed_at:null},{id:randomUUID()},{app_metadata:{role:"DRIVER",tad_driver_registration:f.correlation}}]){
        assert.deepEqual(await finish(f.data,change),{kind:"denied"});
      }
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),0);
      assert.equal(JSON.parse((await f.receipt()).response).state,"AUTH_CREATED");
    });
    await test("AUTH007 denies existing receipt for different identity",async()=>{
      const f=await ready("+18095550114");
      const response=JSON.stringify({state:"AUTH_CREATED",authUserId:randomUUID()});
      await first.idempotencyKey.update({where:{key:f.correlation},data:{response}});
      assert.deepEqual(await f.finish(second),{kind:"conflict"});
      assert.equal((await f.receipt()).response,response);
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),0);
    });
    await test("AUTH007 preserves legacy collision and preexisting subject",async()=>{
      const f=await ready("+18095550115");
      const legacy=await first.driver.create({data:{fullName:"Legacy fixture",phone:"(809) 555-0115"}});
      assert.deepEqual(await f.finish(second),{kind:"conflict"});
      assert.deepEqual(await first.driver.findUniqueOrThrow({where:{id:legacy.id}}),legacy);
      const g=await ready("+18095550116");
      const prior=await first.driver.create({data:{fullName:"Prior fixture",phone:g.data.phone,authUserId:g.id}});
      assert.deepEqual(await g.finish(second),{kind:"conflict"});
      assert.deepEqual(await first.driver.findUniqueOrThrow({where:{id:prior.id}}),prior);
      assert.equal(JSON.parse((await g.receipt()).response).state,"AUTH_CREATED");
    });
    await test("AUTH007 receipt failure rolls back driver and retry commits both",async()=>{
      const f=await ready("+18095550117");
      await sql(`CREATE FUNCTION public.auth007_fixture_reject() RETURNS trigger LANGUAGE plpgsql AS $auth007$
        BEGIN IF NEW."key" = '${f.correlation}' THEN RAISE EXCEPTION 'AUTH007_FIXTURE_FAILURE'; END IF;
        RETURN NEW; END; $auth007$;
        CREATE TRIGGER auth007_fixture_reject BEFORE UPDATE ON public.idempotency_keys
        FOR EACH ROW EXECUTE FUNCTION public.auth007_fixture_reject();`);
      try {
        assert.deepEqual(await f.finish(first),{kind:"retry-required"});
        assert.equal(await second.driver.count({where:{authUserId:f.id}}),0);
        assert.equal(JSON.parse((await f.receipt()).response).state,"AUTH_CREATED");
        assert.deepEqual(await classification(f.id),{origin:"DRIVER_REGISTRATION",registration_correlation:f.correlation,state:"PENDING",entity_id:null});
      } finally {
        await sql("DROP TRIGGER auth007_fixture_reject ON public.idempotency_keys; DROP FUNCTION public.auth007_fixture_reject();");
      }
      assert.equal((await f.finish(second)).kind,"linked");
      assert.equal(JSON.parse((await f.receipt()).response).state,"DRIVER_LINKED");
    });
    await test("AUTH007 lost transaction acknowledgement recovers committed link",async()=>{
      const f=await ready("+18095550118");
      const lost={$transaction:async (...args)=>{
        await first.$transaction(...args);throw new Error("fixture acknowledgement lost");
      }};
      assert.deepEqual(await f.finish(lost),{kind:"retry-required"});
      const row=await second.driver.findUniqueOrThrow({where:{authUserId:f.id}});
      assert.deepEqual(await f.finish(second),{kind:"linked",driverId:row.id});
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),1);
    });
    await test("AUTH007 same model is not a unique taxi plate",async()=>{
      const a=await ready("+18095550119",{vehicleModel:"Shared model",licensePlate:"FIXTURE-A"});
      const b=await ready("+18095550120",{vehicleModel:"Shared model",licensePlate:"FIXTURE-B"});
      const results=await Promise.all([a.finish(first),b.finish(second)]);
      assert.deepEqual(results.map(r=>r.kind),["linked","linked"]);
      const rows=await first.driver.findMany({where:{authUserId:{in:[a.id,b.id]}}});
      assert.equal(rows.length,2);
      for(const row of rows){
        assert.equal(row.taxiPlate,null);
        assert.deepEqual(row.identidadVehicular,{registrationVehicleModel:"Shared model"});
      }
    });


    const { prepareDriverClaimsActivation: prepare } =
      require("../src/modules/auth/driver-claims-preparation.candidate.ts");
    async function linked(phone) {
      const f=await ready(phone);
      const result=await f.finish(first);
      assert.equal(result.kind,"linked");
      return {...f,driverId:result.driverId,
        prepare:(client,form=f.data,change={})=>prepare(f.proof(change),client,bindingKey,form,f.token)};
    }
    await test("AUTH008 prepares only exact committed link and preserves neutral proof",async()=>{
      const f=await linked("+18095550121");
      const driver=await first.driver.findUniqueOrThrow({where:{id:f.driverId}});
      const expected={kind:"claims-pending",driverId:f.driverId};
      assert.deepEqual(await f.prepare(first),expected);
      const receipt=await f.receipt();
      assert.equal(receipt.isLocked,true);
      assert.deepEqual(JSON.parse(receipt.response),{state:"CLAIMS_PENDING",authUserId:f.id,driverId:f.driverId});
      assert.deepEqual(await f.prepare(second),expected);
      assert.deepEqual(await f.finish(second),{kind:"linked",driverId:f.driverId});
      assert.deepEqual(await first.driver.findUniqueOrThrow({where:{id:f.driverId}}),driver);
      assert.deepEqual(await f.receipt(),receipt);
      assert.equal(f.provider.calls.length,1);
      assert.equal(f.user.app_metadata.role,"GUEST");
      assert.equal(f.user.app_metadata.tad_driver_registration,f.correlation);
    });
    await test("AUTH008 concurrent preparation returns same committed receipt",async()=>{
      const f=await linked("+18095550122");
      const results=await Promise.all([f.prepare(first),f.prepare(second)]);
      assert.deepEqual(results,[{kind:"claims-pending",driverId:f.driverId},{kind:"claims-pending",driverId:f.driverId}]);
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),1);
    });
    await test("AUTH008 cannot prepare a reservation before driver linking",async()=>{
      const f=await ready("+18095550123");
      assert.deepEqual(await prepare(f.proof(),first,bindingKey,f.data,f.token),{kind:"denied"});
      assert.equal(JSON.parse((await f.receipt()).response).state,"AUTH_CREATED");
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),0);
    });
    await test("AUTH008 denies changed form and invalid provider proof",async()=>{
      const f=await linked("+18095550124");
      for(const change of [{fullName:"Changed"},{vehicleModel:"Changed"},{attemptId:randomUUID()}]){
        assert.deepEqual(await f.prepare(first,{...f.data,...change}),{kind:"denied"});
      }
      for(const change of [{phone_confirmed_at:null},{id:randomUUID()},{app_metadata:{role:"ADMIN",tad_driver_registration:f.correlation}},
        {app_metadata:{role:"GUEST",tad_driver_registration:"wrong"}}]){
        assert.deepEqual(await f.prepare(second,f.data,change),{kind:"denied"});
      }
      assert.equal(JSON.parse((await f.receipt()).response).state,"DRIVER_LINKED");
    });
    await test("AUTH008 refuses blocked or relinked driver even on pending replay",async()=>{
      const f=await linked("+18095550125");
      assert.equal((await f.prepare(first)).kind,"claims-pending");
      await first.driver.update({where:{id:f.driverId},data:{status:"BLOQUEADO"}});
      assert.deepEqual(await f.prepare(second),{kind:"denied"});
      await first.driver.update({where:{id:f.driverId},data:{status:"PENDIENTE_PAGO",authUserId:null}});
      assert.deepEqual(await f.prepare(second),{kind:"denied"});
      assert.equal(JSON.parse((await f.receipt()).response).state,"CLAIMS_PENDING");
    });
    await test("AUTH008 refuses mismatched driver receipt",async()=>{
      const f=await linked("+18095550126");
      const response=JSON.stringify({state:"DRIVER_LINKED",authUserId:f.id,driverId:randomUUID()});
      await first.idempotencyKey.update({where:{key:f.correlation},data:{response}});
      assert.deepEqual(await f.prepare(second),{kind:"denied"});
      assert.equal((await f.receipt()).response,response);
    });
    await test("AUTH008 lost preparation acknowledgement replays without new writes",async()=>{
      const f=await linked("+18095550127");
      const lost={$transaction:async (...args)=>{
        await first.$transaction(...args);throw new Error("fixture acknowledgement lost");
      }};
      assert.deepEqual(await f.prepare(lost),{kind:"retry-required"});
      const row=await f.receipt();
      assert.deepEqual(await f.prepare(second),{kind:"claims-pending",driverId:f.driverId});
      assert.deepEqual(await f.receipt(),row);
    });

    const { stageDriverClaims: stage } =
      require("../src/modules/auth/driver-claims-staging.candidate.ts");
    async function stagedFixture(phone, mode="normal", prepared=true) {
      const f=await linked(phone);
      if(prepared) assert.equal((await f.prepare(first)).kind,"claims-pending");
      let user={...f.user,app_metadata:{...f.user.app_metadata}};
      const calls=[];
      const provider={
        createIsolatedAnonClient:()=>({auth:{getUser:async supplied=>{
          assert.equal(supplied,f.token);return {data:{user},error:null};
        }}}),
        getClient:()=>({auth:{admin:{updateUserById:async(id,attrs)=>{
          calls.push({id,attrs});
          assert.equal(id,f.id);
          assert.deepEqual(attrs,{app_metadata:{role:"DRIVER",entityId:f.driverId,tad_driver_registration:f.correlation}});
          if(mode==="no-effect") throw new Error("fixture transport failure");
          user={...user,app_metadata:{...user.app_metadata,...attrs.app_metadata}};
          if(mode==="lost-ack") throw new Error("fixture acknowledgement lost");
          if(mode==="revoked") await second.driver.update({where:{id:f.driverId},data:{status:"BLOQUEADO"}});
          return {data:{user},error:null};
        }}}}),
      };
      return {...f,calls,current:()=>user,change:change=>{user={...user,...change};},
        stage:(client,form=f.data)=>stage(provider,client,bindingKey,form,f.token)};
    }
    await test("AUTH009 stages exact claims without removing pending marker",async()=>{
      const f=await stagedFixture("+18095550131");
      const expected={kind:"claims-staged",driverId:f.driverId};
      const before=await first.driver.findUniqueOrThrow({where:{id:f.driverId}});
      assert.deepEqual(await f.stage(first),expected);
      const receipt=await f.receipt();
      assert.equal(receipt.isLocked,true);
      assert.deepEqual(JSON.parse(receipt.response),{state:"CLAIMS_STAGED",authUserId:f.id,driverId:f.driverId});
      assert.equal(f.current().app_metadata.tad_driver_registration,f.correlation);
      assert.deepEqual(await f.stage(second),expected);
      assert.equal(f.calls.length,1);
      assert.deepEqual(await f.receipt(),receipt);
      assert.deepEqual(await first.driver.findUniqueOrThrow({where:{id:f.driverId}}),before);
    });
    await test("AUTH009 concurrent requests invoke admin update at most once",async()=>{
      const f=await stagedFixture("+18095550132");
      const result=await Promise.all([f.stage(first),f.stage(second)]);
      assert.ok(result.some(r=>r.kind==="claims-staged"));
      assert.ok(result.every(r=>["claims-staged","reconciliation-required"].includes(r.kind)));
      assert.equal(f.calls.length,1);
      assert.equal((await f.stage(second)).kind,"claims-staged");
    });
    await test("AUTH009 lost provider acknowledgement reconciles without second write",async()=>{
      const f=await stagedFixture("+18095550133","lost-ack");
      assert.deepEqual(await f.stage(first),{kind:"reconciliation-required"});
      assert.equal(JSON.parse((await f.receipt()).response).state,"CLAIMS_UPDATE_UNKNOWN");
      assert.deepEqual(await f.stage(second),{kind:"claims-staged",driverId:f.driverId});
      assert.equal(f.calls.length,1);
    });
    await test("AUTH009 uncertain provider no-effect stays locked without blind retry",async()=>{
      const f=await stagedFixture("+18095550134","no-effect");
      for(const client of [first,second]) assert.deepEqual(await f.stage(client),{kind:"reconciliation-required"});
      assert.equal(f.calls.length,1);
      const receipt=await f.receipt();
      assert.equal(receipt.isLocked,true);
      assert.equal(JSON.parse(receipt.response).state,"CLAIMS_UPDATE_UNKNOWN");
      assert.equal(f.current().app_metadata.role,"GUEST");
    });
    await test("AUTH009 missing preparation and changed form deny admin writes",async()=>{
      const f=await stagedFixture("+18095550135","normal",false);
      assert.deepEqual(await f.stage(first),{kind:"denied"});
      assert.equal((await f.prepare(first)).kind,"claims-pending");
      assert.deepEqual(await f.stage(second,{...f.data,fullName:"Changed"}),{kind:"denied"});
      assert.equal(f.calls.length,0);
    });
    await test("AUTH009 blocked or mismatched provider identity denies staging",async()=>{
      const f=await stagedFixture("+18095550136");
      f.change({app_metadata:{role:"ADMIN",tad_driver_registration:f.correlation}});
      assert.deepEqual(await f.stage(first),{kind:"denied"});
      f.change({app_metadata:{...f.user.app_metadata}});
      await first.driver.update({where:{id:f.driverId},data:{status:"BLOQUEADO"}});
      assert.deepEqual(await f.stage(second),{kind:"denied"});
      assert.equal(f.calls.length,0);
    });
    await test("AUTH009 revocation during provider write prevents staged receipt",async()=>{
      const f=await stagedFixture("+18095550137","revoked");
      assert.deepEqual(await f.stage(first),{kind:"reconciliation-required"});
      assert.equal(JSON.parse((await f.receipt()).response).state,"CLAIMS_UPDATE_UNKNOWN");
      assert.equal(f.current().app_metadata.tad_driver_registration,f.correlation);
      assert.deepEqual(await f.stage(second),{kind:"denied"});
      assert.equal(f.calls.length,1);
    });
    await test("AUTH009 lost claim acknowledgement never invokes provider",async()=>{
      const f=await stagedFixture("+18095550138");
      const lost={$transaction:async (...args)=>{
        await first.$transaction(...args);throw new Error("fixture claim acknowledgement lost");
      }};
      assert.deepEqual(await f.stage(lost),{kind:"reconciliation-required"});
      assert.deepEqual(await f.stage(second),{kind:"reconciliation-required"});
      assert.equal(f.calls.length,0);
      assert.equal(JSON.parse((await f.receipt()).response).state,"CLAIMS_UPDATE_UNKNOWN");
    });
    await test("AUTH012 provider creation records subject and receipt together",async()=>{
      const data=input(),id=randomUUID();
      const provider=fixtureProvider(async args=>({kind:"created",authUserId:id,correlation:args.correlation}));
      assert.deepEqual(await run(first,provider,data),{kind:"awaiting-phone-verification"});
      const key=provider.calls[0].correlation;
      assert.deepEqual(await classification(id),{origin:"DRIVER_REGISTRATION",registration_correlation:key,state:"PENDING",entity_id:null});
      assert.deepEqual(JSON.parse((await second.idempotencyKey.findUniqueOrThrow({where:{key}})).response),{state:"AUTH_CREATED",authUserId:id});
    });
    await test("AUTH012 recovery rejects an existing administrative classification",async()=>{
      const f=await uncertain();
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin)
        VALUES(CAST(${f.id} AS uuid),'ADMIN')`;
      const before=await classification(f.id);
      assert.deepEqual(await f.call(second),{kind:"denied"});
      assert.equal((await f.receipt()).response,null);
      assert.deepEqual(await classification(f.id),before);
    });
    await test("AUTH012 recovery rejects correlation reserved by another subject",async()=>{
      const f=await uncertain(),other=randomUUID();
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
        VALUES(CAST(${other} AS uuid),'DRIVER_REGISTRATION',${f.correlation})`;
      assert.deepEqual(await f.call(second),{kind:"denied"});
      assert.equal((await f.receipt()).response,null);
      assert.equal(await classification(f.id),null);
    });
    await test("AUTH012 concurrent distinct attempts for same subject cannot both classify",async()=>{
      const id=randomUUID(),a=input(),b=input();
      const provider=fixtureProvider(async args=>({kind:"created",authUserId:id,correlation:args.correlation}));
      const result=await Promise.all([run(first,provider,a),run(second,provider,b)]);
      assert.deepEqual(result.map(x=>x.kind).sort(),["awaiting-phone-verification","reconciliation-required"]);
      const row=await classification(id);
      for(const call of provider.calls){
        const receipt=await second.idempotencyKey.findUniqueOrThrow({where:{key:call.correlation}});
        assert.equal(receipt.response!==null,call.correlation===row.registration_correlation);
      }
    });
    await test("AUTH012 driver link binds classification in same transaction",async()=>{
      const f=await ready("+18095550141");
      const before=await classification(f.id);
      assert.equal(before.state,"PENDING");
      const linked=await f.finish(first);
      assert.equal(linked.kind,"linked");
      assert.deepEqual(await classification(f.id),{...before,state:"BOUND",entity_id:linked.driverId});
      assert.deepEqual(await f.finish(second),linked);
    });
    await test("AUTH012 revoked classification rejects finalization and recovery",async()=>{
      const f=await ready("+18095550142");
      await first.$executeRaw`UPDATE public.auth_subject_registry SET state='REVOKED'
        WHERE auth_subject=CAST(${f.id} AS uuid)`;
      assert.deepEqual(await f.call(second),{kind:"denied"});
      assert.deepEqual(await f.finish(second),{kind:"conflict"});
      assert.equal(await first.driver.count({where:{authUserId:f.id}}),0);
      assert.equal((await classification(f.id)).state,"REVOKED");
    });

    const { verifyClassifiedBusinessSession: admit } =
      require("../src/modules/auth/classified-business-session.candidate.ts");
    function admission(subject, meta, tokenMeta=meta, change={}) {
      const token=jwt.sign({sub:subject,role:"authenticated",aud:"authenticated",
        session_id:randomUUID(),app_metadata:tokenMeta},"fixture-signing-material-not-production",{expiresIn:"5m"});
      const provider={createIsolatedAnonClient:()=>({auth:{getUser:async supplied=>{
        assert.equal(supplied,token);
        return {data:{user:{id:subject,is_anonymous:false,app_metadata:meta,...change}},error:null};
      }}})};
      return (db=first)=>admit(provider,db,token);
    }
    async function revoke(subject) {
      await first.$executeRaw`UPDATE public.auth_subject_registry SET state='REVOKED'
        WHERE auth_subject=CAST(${subject} AS uuid)`;
    }
    async function approvedAdmin() {
      const subject=randomUUID();
      const admin=await first.user.create({data:{email:randomUUID()+"@example.invalid",
        name:"Fixture administrator",password:"synthetic-placeholder",role:"ADMIN"}});
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id)
        VALUES(CAST(${subject} AS uuid),'ADMIN','BOUND',${admin.id})`;
      return {subject,admin,meta:{role:"ADMIN",entityId:admin.id}};
    }
    await test("AUTH013 revoked registry denies preparation and leaves receipt unchanged",async()=>{
      const f=await linked("+18095550151");
      await revoke(f.id);
      const receipt=await f.receipt();
      assert.deepEqual(await f.prepare(second),{kind:"denied"});
      assert.deepEqual(await f.receipt(),receipt);
    });
    await test("AUTH013 revoked registry denies staging without provider writes",async()=>{
      const f=await stagedFixture("+18095550152");
      await revoke(f.id);
      assert.deepEqual(await f.stage(first),{kind:"denied"});
      assert.equal(f.calls.length,0);
      assert.equal(JSON.parse((await f.receipt()).response).state,"CLAIMS_PENDING");
    });
    await test("AUTH013 revocation after staging denies replay",async()=>{
      const f=await stagedFixture("+18095550153");
      assert.equal((await f.stage(first)).kind,"claims-staged");
      await revoke(f.id);
      assert.deepEqual(await f.stage(second),{kind:"denied"});
      assert.equal(f.calls.length,1);
    });
    await test("AUTH013 unknown and driver-classified subjects cannot enter ADMIN",async()=>{
      const a=await approvedAdmin();
      assert.deepEqual(await admission(randomUUID(),a.meta)(),{kind:"denied"});
      const f=await linked("+18095550154");
      assert.deepEqual(await admission(f.id,a.meta)(),{kind:"denied"});
    });
    await test("AUTH013 approved ADMIN requires exact live business role and classification",async()=>{
      const a=await approvedAdmin();
      const check=admission(a.subject,a.meta);
      assert.deepEqual(await check(),{kind:"authorized",authUserId:a.subject,role:"ADMIN",entityId:a.admin.id});
      assert.deepEqual(await admission(a.subject,{...a.meta,entityId:randomUUID()})(),{kind:"denied"});
      await first.user.update({where:{id:a.admin.id},data:{role:"GUEST"}});
      assert.deepEqual(await check(second),{kind:"denied"});
      await first.user.update({where:{id:a.admin.id},data:{role:"ADMIN"}});
      await revoke(a.subject);
      assert.deepEqual(await check(second),{kind:"denied"});
    });
    await test("AUTH013 approved advertiser must be active and cannot bypass enrollment marker",async()=>{
      const subject=randomUUID(),advertiser=await first.advertiser.create({data:{
        email:randomUUID()+"@example.invalid",companyName:"Fixture company",contactName:"Fixture contact"}});
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id)
        VALUES(CAST(${subject} AS uuid),'ADVERTISER','BOUND',${advertiser.id})`;
      const meta={role:"ADVERTISER",entityId:advertiser.id};
      assert.deepEqual(await admission(subject,meta)(),{kind:"authorized",authUserId:subject,role:"ADVERTISER",entityId:advertiser.id});
      assert.deepEqual(await admission(subject,{...meta,tad_onboarding_reservation:"fixture-pending"})(),{kind:"denied"});
      const f=await linked("+18095550155");
      assert.deepEqual(await admission(f.id,meta)(),{kind:"denied"});
      await first.advertiser.update({where:{id:advertiser.id},data:{status:"INACTIVE"}});
      assert.deepEqual(await admission(subject,meta)(second),{kind:"denied"});
    });
    await test("AUTH013 DRIVER requires committed receipt and exact registry correlation",async()=>{
      const f=await linked("+18095550156");
      const meta={role:"DRIVER",entityId:f.driverId,tad_driver_activation:f.correlation};
      const check=admission(f.id,meta);
      assert.deepEqual(await check(),{kind:"denied"});
      // Synthetic receipt only; this fixture does not implement a release writer.
      await first.idempotencyKey.update({where:{key:f.correlation},data:{isLocked:false,
        response:JSON.stringify({state:"SESSION_READY",authUserId:f.id,driverId:f.driverId})}});
      assert.deepEqual(await check(second),{kind:"authorized",authUserId:f.id,role:"DRIVER",entityId:f.driverId});
      assert.deepEqual(await admission(f.id,{role:"DRIVER",entityId:f.driverId})(),{kind:"denied"});
      assert.deepEqual(await admission(f.id,{...meta,tad_driver_activation:"f".repeat(64)})(),{kind:"denied"});
      await revoke(f.id);
      assert.deepEqual(await check(second),{kind:"denied"});
    });
    await test("AUTH013 stale provider claims pending markers and database outage deny access",async()=>{
      const a=await approvedAdmin();
      assert.deepEqual(await admission(a.subject,a.meta,{...a.meta,role:"ADVERTISER"})(),{kind:"denied"});
      assert.deepEqual(await admission(a.subject,{...a.meta,tad_driver_registration:"a".repeat(64)})(),{kind:"denied"});
      assert.deepEqual(await admission(a.subject,a.meta,a.meta,{is_anonymous:true})(),{kind:"denied"});
      assert.deepEqual(await admission(a.subject,a.meta)({$transaction:async()=>{throw new Error("fixture unavailable");}}),{kind:"unavailable"});
    });

    const { checkClassifiedRoleWrite: checkWrite } =
      require("../src/modules/auth/classified-role-writer.candidate.ts");
    function writerProof(subject, meta, change={}) {
      const writes=[];
      const provider={getClient:()=>({auth:{admin:{
        getUserById:async id=>{assert.equal(id,subject);
          return {data:{user:{id:subject,is_anonymous:false,app_metadata:meta,...change}},error:null};},
        updateUserById:async (...args)=>{writes.push(args);throw new Error("unexpected provider write");}
      }}})};
      return {writes,check:(target,db=first)=>checkWrite(provider,db,subject,target)};
    }
    await test("AUTH014 registry writer denies unclassified and driver subjects despite missing markers",async()=>{
      const a=await approvedAdmin();
      for(const subject of [randomUUID(),(await linked("+18095550161")).id]){
        const p=writerProof(subject,{});
        assert.deepEqual(await p.check(a.meta),{kind:"denied"});
        assert.equal(p.writes.length,0);
      }
    });
    await test("AUTH014 registry writer requires exact administrator binding and live role",async()=>{
      const a=await approvedAdmin(),p=writerProof(a.subject,{role:"GUEST"});
      assert.deepEqual(await p.check(a.meta),{kind:"eligible",...a.meta});
      assert.deepEqual(await p.check({...a.meta,entityId:randomUUID()}),{kind:"denied"});
      assert.deepEqual(await writerProof(a.subject,{role:"DRIVER"}).check(a.meta),{kind:"denied"});
      assert.deepEqual(await writerProof(a.subject,{tad_driver_registration:"a".repeat(64)}).check(a.meta),{kind:"denied"});
      await first.user.update({where:{id:a.admin.id},data:{role:"GUEST"}});
      assert.deepEqual(await p.check(a.meta,second),{kind:"denied"});
      await first.user.update({where:{id:a.admin.id},data:{role:"ADMIN"}});
      await revoke(a.subject);
      assert.deepEqual(await p.check(a.meta,second),{kind:"denied"});
      assert.equal(p.writes.length,0);
    });
    await test("AUTH014 advertiser writer requires exact committed onboarding receipt",async()=>{
      const subject=randomUUID(),advertiser=await first.advertiser.create({data:{
        email:randomUUID()+"@example.invalid",companyName:"Fixture company",contactName:"Fixture contact"}});
      const target={role:"ADVERTISER",entityId:advertiser.id};
      const correlation="e".repeat(64);
      const campaign=await first.campaign.create({data:{advertiserId:advertiser.id,
        name:"Fixture classified campaign",advertiser:"Fixture company",startDate:new Date(),
        endDate:new Date(Date.now()+60000),status:"PENDING_PAYMENT",active:false}});
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id,registration_correlation,original_campaign_id)
        VALUES(CAST(${subject} AS uuid),'ADVERTISER','BOUND',${advertiser.id},${correlation},CAST(${campaign.id} AS uuid))`;
      const p=writerProof(subject,{...target,tad_onboarding_reservation:correlation});
      assert.deepEqual(await p.check(target),{kind:"denied"});
      const receipt=await first.idempotencyKey.create({data:{
        key:correlation,driverId:"public-advertiser-onboarding:single-use:v1",
        path:"/onboarding/advertiser",method:"POST",requestHash:createHash("sha256").update("public-advertiser-onboarding:single-use:v1").digest("hex"),
        isLocked:false,expiresAt:new Date(Date.now()+60000),
        response:JSON.stringify({state:"COMMITTED",authUserId:subject,advertiserId:advertiser.id,campaignId:campaign.id})
      }});
      assert.deepEqual(await p.check(target),{kind:"eligible",...target});
      assert.deepEqual(await writerProof(subject,target).check(target),{kind:"denied"});
      assert.deepEqual(await writerProof(subject,{...target,tad_onboarding_reservation:"d".repeat(64)}).check(target),{kind:"denied"});
      assert.deepEqual(await admission(subject,{...target,tad_onboarding_reservation:correlation})(),{kind:"authorized",authUserId:subject,...target});
      await first.idempotencyKey.update({where:{key:receipt.key},data:{response:JSON.stringify({
        state:"COMMITTED",authUserId:randomUUID(),advertiserId:advertiser.id,campaignId:campaign.id})}});
      assert.deepEqual(await p.check(target),{kind:"denied"});
      assert.equal(p.writes.length,0);
    });
    await test("AUTH014 provider mismatch or registry outage cannot authorize metadata write",async()=>{
      const a=await approvedAdmin();
      assert.deepEqual(await writerProof(a.subject,a.meta,{id:randomUUID()}).check(a.meta),{kind:"denied"});
      const p=writerProof(a.subject,a.meta);
      assert.deepEqual(await p.check(a.meta,{$transaction:async()=>{throw new Error("fixture unavailable");}}),{kind:"unavailable"});
      assert.equal(p.writes.length,0);
    });

    await test("AUTH015 classified advertiser requires persistent correlation in both token and provider",async()=>{
      const subject=randomUUID(),advertiser=await first.advertiser.create({data:{
        email:randomUUID()+"@example.invalid",companyName:"Fixture company",contactName:"Fixture contact"}});
      const correlation="c".repeat(64);
      const target={role:"ADVERTISER",entityId:advertiser.id};
      const meta={...target,tad_onboarding_reservation:correlation};
      const campaign=await first.campaign.create({data:{advertiserId:advertiser.id,
        name:"Fixture classified campaign",advertiser:"Fixture company",startDate:new Date(),
        endDate:new Date(Date.now()+60000),status:"PENDING_PAYMENT",active:false}});
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id,registration_correlation,original_campaign_id)
        VALUES(CAST(${subject} AS uuid),'ADVERTISER','BOUND',${advertiser.id},${correlation},CAST(${campaign.id} AS uuid))`;
      assert.deepEqual(await admission(subject,meta)(),{kind:"denied"});
      await first.idempotencyKey.create({data:{key:correlation,driverId:"public-advertiser-onboarding:single-use:v1",
        path:"/onboarding/advertiser",method:"POST",requestHash:createHash("sha256").update("public-advertiser-onboarding:single-use:v1").digest("hex"),
        isLocked:false,expiresAt:new Date(Date.now()+60000),response:JSON.stringify({state:"COMMITTED",authUserId:subject,advertiserId:advertiser.id,campaignId:campaign.id})}});
      const expected={kind:"authorized",authUserId:subject,...target};
      assert.deepEqual(await admission(subject,meta)(),expected);
      for(const [provider,token] of [[target,target],[meta,target],[target,meta],[{...target,tad_onboarding_reservation:"d".repeat(64)},meta]]){
        assert.deepEqual(await admission(subject,provider,token)(),{kind:"denied"});
      }
      await first.idempotencyKey.update({where:{key:correlation},data:{isLocked:true}});
      assert.deepEqual(await admission(subject,meta)(),{kind:"denied"});
      await first.idempotencyKey.update({where:{key:correlation},data:{isLocked:false,response:JSON.stringify({state:"COMMITTED",authUserId:randomUUID(),advertiserId:advertiser.id,campaignId:campaign.id})}});
      assert.deepEqual(await admission(subject,meta)(),{kind:"denied"});
      await first.idempotencyKey.update({where:{key:correlation},data:{response:JSON.stringify({state:"COMMITTED",authUserId:subject,advertiserId:advertiser.id,campaignId:campaign.id})}});
      await revoke(subject);
      assert.deepEqual(await admission(subject,meta)(second),{kind:"denied"});
      assert.deepEqual(await writerProof(subject,meta).check(target,second),{kind:"denied"});
    });

    const {commitClassifiedAdvertiserRegistration:commitAdvertiser} =
      require("../src/modules/auth/advertiser-classified-commit.candidate.ts");
    const advertiserNamespace="public-advertiser-onboarding:single-use:v1";
    const advertiserHash=createHash("sha256").update(advertiserNamespace).digest("hex");
    async function enrollment(correlation=createHash("sha256").update(randomUUID()).digest("hex"), reserve=true, reviewedRequestHash=undefined) {
      const subject=randomUUID(),email=randomUUID()+"@example.invalid";
      const proof={id:subject,email,is_anonymous:false,app_metadata:{role:"ADVERTISER",tad_onboarding_reservation:correlation}};
      const input={correlation,advertiserId:randomUUID(),campaignId:randomUUID(),reviewedRequestHash};
      const createdReceipt=JSON.stringify({state:"AUTH_CREATED",authUserId:subject});
      if(reserve) await first.idempotencyKey.create({data:{key:correlation,driverId:advertiserNamespace,
        path:"/onboarding/advertiser",method:"POST",requestHash:reviewedRequestHash??advertiserHash,isLocked:true,
        expiresAt:new Date(Date.now()+60000),response:createdReceipt}});
      const receipt=()=>second.idempotencyKey.findUniqueOrThrow({where:{key:correlation}});
      const rows=async()=>({
        advertiser:await second.advertiser.count({where:{id:input.advertiserId}}),
        campaign:await second.campaign.count({where:{id:input.campaignId}}),
        classification:await classification(subject)
      });
      const create=(db=first,p=proof)=>db.$transaction(async tx=>{
        await tx.advertiser.create({data:{id:input.advertiserId,email,companyName:"Fixture enrollment",
          contactName:"Fixture contact",status:"PENDING_REVIEW"}});
        await tx.campaign.create({data:{id:input.campaignId,advertiserId:input.advertiserId,
          name:"Fixture campaign",advertiser:"Fixture enrollment",startDate:new Date(),
          endDate:new Date(Date.now()+60000),status:"PENDING_PAYMENT",active:false}});
        await commitAdvertiser(tx,p,input);
      });
      const replay=(db=second,p=proof)=>db.$transaction(tx=>commitAdvertiser(tx,p,input));
      return {subject,email,proof,input,receipt,rows,create,replay,createdReceipt};
    }
    await test("AUTH015 atomic advertiser commit and exact internal replay",async()=>{
      const f=await enrollment();
      await f.create();
      assert.deepEqual(await f.rows(),{advertiser:1,campaign:1,classification:{
        origin:"ADVERTISER",registration_correlation:f.input.correlation,state:"BOUND",entity_id:f.input.advertiserId}});
      const receipt=await f.receipt();
      assert.equal(receipt.isLocked,false);
      assert.deepEqual(JSON.parse(receipt.response),{state:"COMMITTED",authUserId:f.subject,
        advertiserId:f.input.advertiserId,campaignId:f.input.campaignId});
      await f.replay();
      assert.deepEqual(await f.receipt(),receipt);
      await revoke(f.subject);
      await assert.rejects(f.replay());
      assert.equal((await f.rows()).classification.state,"REVOKED");
    });
    await test("AUTH015 atomic advertiser rejects incompatible provider evidence and rolls back business rows",async()=>{
      const f=await enrollment();
      for(const change of [{id:"invalid"},{email:"different@example.invalid"},{is_anonymous:true},
        {app_metadata:{...f.proof.app_metadata,tad_onboarding_reservation:"a".repeat(64)}},
        {app_metadata:{...f.proof.app_metadata,entityId:f.input.advertiserId}},
        {app_metadata:{...f.proof.app_metadata,tad_driver_activation:"b".repeat(64)}}]){
        await assert.rejects(f.create(first,{...f.proof,...change}));
        assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:null});
        assert.equal((await f.receipt()).response,f.createdReceipt);
        assert.equal((await f.receipt()).isLocked,true);
      }
    });
    await test("AUTH015 atomic advertiser rejects empty or different durable subject evidence",async()=>{
      const f=await enrollment();
      for(const response of [null,JSON.stringify({state:"AUTH_CREATED",authUserId:randomUUID()})]){
        await first.idempotencyKey.update({where:{key:f.input.correlation},data:{response}});
        await assert.rejects(f.create());
        assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:null});
        assert.equal((await f.receipt()).response,response);
        assert.equal((await f.receipt()).isLocked,true);
      }
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{response:f.createdReceipt}});
      await f.create();
      assert.equal((await f.rows()).classification.state,"BOUND");
    });
    await test("AUTH015 atomic advertiser requires exact reservation scope",async()=>{
      const f=await enrollment();
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:"a".repeat(64)}});
      await assert.rejects(f.create());
      assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:null});
      assert.equal((await f.receipt()).isLocked,true);
    });
    await test("AUTH015 atomic advertiser cannot adopt legacy or foreign classification",async()=>{
      const f=await enrollment();
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id)
        VALUES(CAST(${f.subject} AS uuid),'ADVERTISER','BOUND',${f.input.advertiserId})`;
      const before=await classification(f.subject);
      await assert.rejects(f.create());
      assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:before});
      assert.equal((await f.receipt()).response,f.createdReceipt);
      const g=await enrollment();
      await first.$executeRaw`INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
        VALUES(CAST(${randomUUID()} AS uuid),'DRIVER_REGISTRATION',${g.input.correlation})`;
      await assert.rejects(g.create());
      assert.deepEqual(await g.rows(),{advertiser:0,campaign:0,classification:null});
      assert.equal((await g.receipt()).isLocked,true);
    });
    await test("AUTH015 atomic advertiser rolls back registry and business rows when receipt write fails",async()=>{
      const f=await enrollment();
      await sql("CREATE FUNCTION public.fixture_reject_advertiser_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.\"key\" = '"+f.input.correlation+"' AND NOT NEW.\"isLocked\" THEN RAISE EXCEPTION 'fixture receipt fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_reject_advertiser_commit BEFORE UPDATE ON public.idempotency_keys FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_advertiser_commit();");
      try {
        await assert.rejects(f.create());
        assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:null});
        assert.equal((await f.receipt()).response,f.createdReceipt);
        assert.equal((await f.receipt()).isLocked,true);
      } finally {
        await sql("DROP TRIGGER fixture_reject_advertiser_commit ON public.idempotency_keys; DROP FUNCTION public.fixture_reject_advertiser_commit()");
      }
      await f.create(second);
      assert.equal((await f.rows()).classification.state,"BOUND");
    });
    await test("AUTH015 atomic advertiser concurrent contenders commit one complete enrollment",async()=>{
      const f=await enrollment(),g=await enrollment(f.input.correlation,false);
      const result=await Promise.allSettled([f.create(first),g.create(second)]);
      assert.equal(result.filter(x=>x.status==="fulfilled").length,1);
      assert.equal(result[0].status,"fulfilled");
      const winner=f,loser=g;
      assert.equal((await winner.rows()).classification.state,"BOUND");
      assert.deepEqual(await loser.rows(),{advertiser:0,campaign:0,classification:null});
      assert.equal(JSON.parse((await winner.receipt()).response).authUserId,winner.subject);
      await winner.replay();
      await assert.rejects(loser.replay());
    });
    await test("AUTH015 atomic advertiser lost commit acknowledgement permits exact internal replay only",async()=>{
      const f=await enrollment();
      const lost={$transaction:async fn=>{await first.$transaction(fn);throw new Error("fixture lost commit acknowledgement");}};
      await assert.rejects(f.create(lost),/fixture lost commit acknowledgement/);
      assert.equal((await f.rows()).classification.state,"BOUND");
      await f.replay(second);
      await assert.rejects(f.replay(second,{...f.proof,id:randomUUID()}));
      assert.equal(JSON.parse((await f.receipt()).response).authUserId,f.subject);
    });

    await test("AUTH015 classified advertiser accepts exact reviewed v2 binding only",async()=>{
      const hash="v2:fixture-key:"+"a".repeat(64);
      const f=await enrollment(undefined,true,hash);
      const before=await f.receipt();
      for(const reviewed of [undefined,"v2:fixture-key:"+"b".repeat(64),"v2:fixture-key:invalid",null,advertiserHash]){
        f.input.reviewedRequestHash=reviewed;
        await assert.rejects(f.create());
        assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:null});
        assert.deepEqual(await f.receipt(),before);
      }
      f.input.reviewedRequestHash=hash;
      await f.create();
      const committed=await f.receipt();
      assert.equal(committed.requestHash,hash);
      assert.equal(committed.isLocked,false);
      assert.equal((await f.rows()).classification.state,"BOUND");
      await f.replay();
      f.input.reviewedRequestHash=undefined;
      await assert.rejects(f.replay());
      f.input.reviewedRequestHash=hash;
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:advertiserHash}});
      await assert.rejects(f.replay());
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:hash}});
      await f.replay();
      assert.deepEqual(await f.receipt(),committed);
    });
    await test("AUTH015 classified advertiser cannot upgrade legacy receipt by supplying v2 proof",async()=>{
      const f=await enrollment();
      f.input.reviewedRequestHash="v2:fixture-key:"+"a".repeat(64);
      await assert.rejects(f.create());
      assert.deepEqual(await f.rows(),{advertiser:0,campaign:0,classification:null});
      assert.equal((await f.receipt()).requestHash,advertiserHash);
      f.input.reviewedRequestHash=undefined;
      await f.create();
      assert.equal((await f.receipt()).isLocked,false);
    });

    const {createRegistryAdvertiserLinkAuthority:registryAuthority} =
      require("../src/modules/auth/registry-advertiser-link-authority.candidate.ts");
    const {resolveFinancialAdvertiserLink:resolveRegistryLink} =
      require("../src/modules/auth/financial-advertiser-link.ts");
    function registryResolve(f, db=second, subject=f.subject, entity=f.input.advertiserId, correlation=f.input.correlation) {
      return db.$transaction(tx=>resolveRegistryLink(tx,registryAuthority(tx),subject,entity,correlation),
        {isolationLevel:"RepeatableRead"});
    }
    await test("AUTH015 durable advertiser authority rejects receipt and caller downgrade",async()=>{
      const hash="v2:fixture-key:"+"a".repeat(64),other="v2:fixture-key:"+"b".repeat(64);
      const f=await enrollment(undefined,true,hash);
      assert.deepEqual(await registryResolve(f),{kind:"denied"});
      await f.create();
      const expected={kind:"advertiser-committed-link",authUserId:f.subject,entityId:f.input.advertiserId,correlation:f.input.correlation};
      assert.deepEqual(await registryResolve(f),expected);
      const rows=await second.$queryRaw`SELECT reviewed_request_hash FROM public.auth_subject_registry WHERE auth_subject=CAST(${f.subject} AS uuid)`;
      assert.deepEqual(rows,[{reviewed_request_hash:hash}]);
      for(const changed of [advertiserHash,other]){
        await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:changed}});
        assert.deepEqual(await registryResolve(f),{kind:"denied"});
        f.input.reviewedRequestHash=changed===advertiserHash?undefined:changed;
        await assert.rejects(f.replay());
      }
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:hash}});
      f.input.reviewedRequestHash=hash;
      await f.replay();
      assert.deepEqual(await registryResolve(f),expected);
      await assert.rejects(first.$executeRaw`UPDATE public.auth_subject_registry SET reviewed_request_hash=NULL WHERE auth_subject=CAST(${f.subject} AS uuid)`);
      for(const args of [[randomUUID(),f.input.advertiserId,f.input.correlation],[f.subject,randomUUID(),f.input.correlation],[f.subject,f.input.advertiserId,"f".repeat(64)]]){
        assert.deepEqual(await registryResolve(f,second,...args),{kind:"denied"});
      }
      await revoke(f.subject);
      assert.deepEqual(await registryResolve(f),{kind:"denied"});
      await assert.rejects(f.replay());
    });
    await test("AUTH015 legacy registry authority cannot silently upgrade to v2",async()=>{
      const f=await enrollment();
      await f.create();
      assert.equal((await registryResolve(f)).kind,"advertiser-committed-link");
      const hash="v2:fixture-key:"+"a".repeat(64);
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:hash}});
      assert.deepEqual(await registryResolve(f),{kind:"denied"});
      f.input.reviewedRequestHash=hash;
      await assert.rejects(f.replay());
      await assert.rejects(first.$executeRaw`UPDATE public.auth_subject_registry SET reviewed_request_hash=${hash} WHERE auth_subject=CAST(${f.subject} AS uuid)`);
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{requestHash:advertiserHash}});
      f.input.reviewedRequestHash=undefined;
      await f.replay();
      assert.equal((await registryResolve(f)).kind,"advertiser-committed-link");
    });

    await test("AUTH015 classified admission and writer deny versioned receipt substitution",async()=>{
      const hash="v2:fixture-key:"+"a".repeat(64);
      const f=await enrollment(undefined,true,hash);
      await f.create();
      await first.advertiser.update({where:{id:f.input.advertiserId},data:{status:"ACTIVE"}});
      const target={role:"ADVERTISER",entityId:f.input.advertiserId};
      const meta={...target,tad_onboarding_reservation:f.input.correlation};
      const admitSession=admission(f.subject,meta);
      const writer=writerProof(f.subject,meta);
      const expected={kind:"authorized",authUserId:f.subject,...target};
      assert.deepEqual(await admitSession(),expected);
      assert.deepEqual(await writer.check(target),{kind:"eligible",...target});
      const receipt=await f.receipt();
      for(const data of [
        {requestHash:advertiserHash},
        {requestHash:"v2:fixture-key:"+"b".repeat(64)},
        {responseHeaders:"unexpected"},
        {isLocked:true},
        {response:JSON.stringify({state:"AUTH_CREATED",authUserId:f.subject})},
        {response:JSON.stringify({...JSON.parse(receipt.response),campaignId:randomUUID()})},
      ]){
        await first.idempotencyKey.update({where:{key:f.input.correlation},data});
        assert.deepEqual(await admitSession(second),{kind:"denied"});
        assert.deepEqual(await writer.check(target,second),{kind:"denied"});
        await first.idempotencyKey.update({where:{key:f.input.correlation},data:{
          requestHash:hash,responseHeaders:null,isLocked:false,response:receipt.response}});
      }
      assert.deepEqual(await admitSession(second),expected);
      assert.deepEqual(await writer.check(target,second),{kind:"eligible",...target});
      await revoke(f.subject);
      assert.deepEqual(await admitSession(second),{kind:"denied"});
      assert.deepEqual(await writer.check(target,second),{kind:"denied"});
      assert.equal(writer.writes.length,0);
    });

    await test("AUTH015 original campaign evidence rejects substitution and separates identity from resource lifecycle",async()=>{
      const f=await enrollment(undefined,true,"v2:fixture-key:"+"a".repeat(64));
      await f.create();
      await first.advertiser.update({where:{id:f.input.advertiserId},data:{status:"ACTIVE"}});
      const target={role:"ADVERTISER",entityId:f.input.advertiserId};
      const meta={...target,tad_onboarding_reservation:f.input.correlation};
      const admit=admission(f.subject,meta),writer=writerProof(f.subject,meta);
      const authorized={kind:"authorized",authUserId:f.subject,...target};
      const eligible={kind:"eligible",...target};
      const originalId=f.input.campaignId;
      const receipt=await f.receipt();
      const alternate=await first.campaign.create({data:{advertiserId:target.entityId,
        name:"Same owner alternate",advertiser:"Fixture",startDate:new Date(),
        endDate:new Date(Date.now()+60000),status:"PENDING_PAYMENT",active:false}});
      assert.deepEqual(await admit(),authorized);
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{
        response:JSON.stringify({...JSON.parse(receipt.response),campaignId:alternate.id})}});
      assert.deepEqual(await admit(second),{kind:"denied"});
      assert.deepEqual(await writer.check(target,second),{kind:"denied"});
      assert.deepEqual(await registryResolve(f),{kind:"denied"});
      f.input.campaignId=alternate.id;
      await assert.rejects(f.replay());
      f.input.campaignId=originalId;
      await first.idempotencyKey.update({where:{key:f.input.correlation},data:{response:receipt.response}});
      await first.campaign.update({where:{id:originalId},data:{status:"EXPIRED",active:false}});
      assert.deepEqual(await admit(second),authorized);
      assert.deepEqual(await writer.check(target,second),eligible);
      // Simulate historical resource loss via fixture-only direct SQL. No API
      // deletion path is being enabled. Financial resolution must still deny.
      await first.campaign.delete({where:{id:originalId}});
      assert.deepEqual(await registryResolve(f),{kind:"denied"});
      assert.deepEqual(await admit(second),authorized);
      assert.deepEqual(await writer.check(target,second),eligible);
      await revoke(f.subject);
      assert.deepEqual(await admit(second),{kind:"denied"});
      assert.deepEqual(await writer.check(target,second),{kind:"denied"});
      assert.equal(writer.writes.length,0);
    });

    const {buildAdvertiserRecoveryBinding:bindAdvertiser,reserveBoundAdvertiserRegistration:reserveAdvertiser} =
      require("../src/modules/auth/advertiser-recovery-binding.candidate.ts");
    const {recoverAdvertiserProvisioningReceipt:recoverAdvertiser} =
      require("../src/modules/auth/advertiser-provisioning-recovery.candidate.ts");
    const advertiserKey={id:"fixture-key",secret:Buffer.alloc(32,23)};
    const recoveryDenied={kind:"denied"}, recoveryOk={kind:"receipt-recovered"};
    async function interruptedAdvertiser(legacy=false) {
      const form={attemptId:randomUUID(),email:randomUUID()+"@example.invalid",
        name:"Fixture contact",companyName:"Fixture company",phone:"8095550101",
        targetCity:"Santiago",expectedScreens:3,campaignMonths:2,includeProduction:true,
        referralCode:"FIXTURE",fileMetadata:{name:"fixture.mp4",size:123,type:"video/mp4"}};
      const offer={referrerId:randomUUID(),subtotalMinor:1500000};
      const binding=bindAdvertiser(advertiserKey,form,offer);
      assert.ok(binding);
      const user={id:randomUUID(),email:binding.email,is_anonymous:false,email_confirmed_at:"2026-01-01T00:00:00Z",
        app_metadata:{role:"ADVERTISER",tad_onboarding_reservation:binding.correlation}};
      const token=(changes={})=>jwt.sign({sub:user.id,session_id:randomUUID(),
        role:"authenticated",aud:"authenticated",email:user.email,app_metadata:user.app_metadata,
        exp:Math.floor(Date.now()/1000)+300,...changes},"fixture-only-signing-material");
      if(legacy) await first.idempotencyKey.create({data:{key:binding.correlation,driverId:advertiserNamespace,
        path:"/onboarding/advertiser",method:"POST",requestHash:advertiserHash,
        isLocked:true,expiresAt:new Date(Date.now()+60000)}});
      else assert.deepEqual(await reserveAdvertiser(first,advertiserKey,form,offer),{
        kind:"reserved",correlation:binding.correlation,requestHash:binding.requestHash});
      const calls=[];
      const proof=(change={},error=null)=>({createIsolatedAnonClient:()=>({
        auth:{getUser:async supplied=>{calls.push(supplied);return {data:{user:{...user,...change}},error};}}
      })});
      const call=(db=first,options={})=>recoverAdvertiser(
        proof(options.user,options.error),db,options.key??advertiserKey,
        options.form??form,options.offer??offer,options.token??token());
      const receipt=()=>second.idempotencyKey.findUniqueOrThrow({where:{key:binding.correlation}});
      return {form,offer,binding,user,token,call,receipt,calls};
    }
    await test("AUTH015 advertiser binding preserves attempt key and authenticates every business field",async()=>{
      const f=await interruptedAdvertiser();
      const {form,offer,binding}=f;
      assert.equal(binding.correlation,createHash("sha256").update(JSON.stringify([advertiserNamespace,form.attemptId])).digest("hex"));
      assert.match(binding.requestHash,/^v2:fixture-key:[a-f0-9]{64}$/);
      assert.deepEqual(bindAdvertiser(advertiserKey,{...form,attemptId:form.attemptId.toUpperCase(),email:form.email.toUpperCase()},offer),binding);
      for(const changed of [{name:"Different"},{companyName:"Other company"},{phone:"8295550101"},
        {targetCity:"Other"},{expectedScreens:4},{campaignMonths:3},{includeProduction:false},
        {referralCode:"OTHER"},{fileMetadata:{...form.fileMetadata,size:124}},
        {fileMetadata:{...form.fileMetadata,name:"other.mp4"}},
        {fileMetadata:{...form.fileMetadata,type:"video/webm"}}]){
        const changedBinding=bindAdvertiser(advertiserKey,{...form,...changed},offer);
        assert.equal(changedBinding.correlation,binding.correlation);
        assert.notEqual(changedBinding.requestHash,binding.requestHash);
      }
      for(const changed of [{subtotalMinor:offer.subtotalMinor+1},{referrerId:randomUUID()}]){
        assert.notEqual(bindAdvertiser(advertiserKey,form,{...offer,...changed}).requestHash,binding.requestHash);
      }
      const {campaignMonths,includeProduction,...defaults}=form;
      assert.deepEqual(bindAdvertiser(advertiserKey,defaults,offer),bindAdvertiser(advertiserKey,{...defaults,campaignMonths:1,includeProduction:false},offer));
      for(const invalid of [{email:"invalid"},{name:" "},{name:"x".repeat(201)},{expectedScreens:0},{campaignMonths:13},
        {includeProduction:"true"},{fileMetadata:{...form.fileMetadata,size:NaN}},{referralCode:undefined}]){
        assert.equal(bindAdvertiser(advertiserKey,{...form,...invalid},offer),null);
      }
      assert.equal(bindAdvertiser({id:"fixture-key",secret:Buffer.alloc(31)},form,offer),null);
      assert.notEqual(bindAdvertiser({id:"next-key",secret:advertiserKey.secret},form,offer).requestHash,binding.requestHash);
      assert.equal(JSON.stringify(await f.receipt()).includes(form.email),false);
      assert.equal(JSON.stringify(await f.receipt()).includes(form.companyName),false);
    });
    await test("AUTH015 bound advertiser reservation permits one insertion and never adopts legacy attempts",async()=>{
      const f=await interruptedAdvertiser();
      const old=await interruptedAdvertiser(true);
      const before=await old.receipt();
      assert.deepEqual(await reserveAdvertiser(second,advertiserKey,old.form,old.offer),{kind:"reconciliation-required"});
      assert.deepEqual(await old.receipt(),before);
      const form={...f.form,attemptId:randomUUID()};
      const results=await Promise.all([
        reserveAdvertiser(first,advertiserKey,form,f.offer),
        reserveAdvertiser(second,advertiserKey,{...form,companyName:"Other fixture"},f.offer),
      ]);
      assert.equal(results.filter(x=>x.kind==="reserved").length,1);
      const winner=results.find(x=>x.kind==="reserved");
      const row=await first.idempotencyKey.findUniqueOrThrow({where:{key:winner.correlation}});
      assert.equal(row.requestHash,winner.requestHash);
      assert.equal(row.isLocked,true);
      assert.equal(row.response,null);
      assert.deepEqual(await reserveAdvertiser(first,advertiserKey,form,f.offer),{kind:"reconciliation-required"});
      const lostForm={...form,attemptId:randomUUID()};
      const lost={idempotencyKey:{createMany:async args=>{await first.idempotencyKey.createMany(args);throw Error("fixture ACK lost");}}};
      assert.deepEqual(await reserveAdvertiser(lost,advertiserKey,lostForm,f.offer),{kind:"reconciliation-required"});
      assert.deepEqual(await reserveAdvertiser(second,advertiserKey,lostForm,f.offer),{kind:"reconciliation-required"});
    });
    await test("AUTH015 advertiser confirmed identity recovers empty receipt and exact replay only",async()=>{
      const f=await interruptedAdvertiser();
      const counts=await Promise.all([first.advertiser.count(),first.campaign.count()]);
      assert.deepEqual(await f.call(),recoveryOk);
      const row=await f.receipt();
      assert.deepEqual(JSON.parse(row.response),{state:"AUTH_CREATED",authUserId:f.user.id});
      assert.equal(row.isLocked,true);
      assert.deepEqual(await f.call(second),recoveryOk);
      assert.deepEqual(await f.receipt(),row);
      assert.deepEqual(await Promise.all([first.advertiser.count(),first.campaign.count()]),counts);
      assert.equal(await classification(f.user.id),null);
    });
    await test("AUTH015 advertiser recovery concurrent calls converge without unlocking",async()=>{
      const f=await interruptedAdvertiser();
      assert.deepEqual(await Promise.all([f.call(first),f.call(second)]),[recoveryOk,recoveryOk]);
      assert.equal((await f.receipt()).isLocked,true);
      assert.deepEqual(JSON.parse((await f.receipt()).response),{state:"AUTH_CREATED",authUserId:f.user.id});
    });
    await test("AUTH015 advertiser recovery rejects changed request price key or legacy sentinel",async()=>{
      const f=await interruptedAdvertiser();
      for(const options of [{form:{...f.form,name:"Other"}},{form:{...f.form,attemptId:randomUUID()}},
        {offer:{...f.offer,subtotalMinor:f.offer.subtotalMinor+1}},
        {key:{...advertiserKey,secret:Buffer.alloc(32,99)}},
        {key:{...advertiserKey,id:"next-key"}}]){
        assert.deepEqual(await f.call(first,options),recoveryDenied);
      }
      assert.equal((await f.receipt()).response,null);
      const old=await interruptedAdvertiser(true);
      assert.deepEqual(await old.call(),recoveryDenied);
      assert.equal((await old.receipt()).response,null);
    });
    await test("AUTH015 advertiser recovery requires current matching confirmed identity and token shape",async()=>{
      const f=await interruptedAdvertiser();
      for(const user of [{id:randomUUID()},{email:"different@example.invalid"},{email_confirmed_at:null},{is_anonymous:true},
        {phone:"18095550101"},{app_metadata:{...f.user.app_metadata,role:"ADMIN"}},
        {app_metadata:{...f.user.app_metadata,entityId:randomUUID()}},
        {app_metadata:{...f.user.app_metadata,tad_driver_activation:"fixture"}},
        {app_metadata:{role:"ADVERTISER"}}]){
        assert.deepEqual(await f.call(first,{user}),recoveryDenied);
      }
      for(const change of [{session_id:"invalid"},{role:"service_role"},{exp:1},{type:"pairing"},
        {email:"other@example.invalid"},{app_metadata:{role:"ADVERTISER"}}]){
        assert.deepEqual(await f.call(first,{token:f.token(change)}),recoveryDenied);
      }
      assert.deepEqual(await f.call(first,{error:new Error("fixture provider rejected")}),recoveryDenied);
      assert.equal((await f.receipt()).response,null);
    });
    await test("AUTH015 advertiser recovery cannot overwrite foreign completed or malformed receipt",async()=>{
      const f=await interruptedAdvertiser();
      for(const data of [{response:JSON.stringify({state:"AUTH_CREATED",authUserId:randomUUID()})},
        {response:"unexpected"},{response:null,responseHeaders:"unexpected"},
        {response:JSON.stringify({state:"COMMITTED",authUserId:f.user.id}),isLocked:false,responseHeaders:null}]){
        await first.idempotencyKey.update({where:{key:f.binding.correlation},data});
        const before=await f.receipt();
        assert.deepEqual(await f.call(),recoveryDenied);
        assert.deepEqual(await f.receipt(),before);
      }
    });
    await test("AUTH015 advertiser recovery lost database acknowledgement revalidates exact evidence",async()=>{
      const f=await interruptedAdvertiser();
      const lost={idempotencyKey:{
        updateMany:async args=>{const result=await first.idempotencyKey.updateMany(args);assert.equal(result.count,1);throw Error("fixture ACK lost");},
        findFirst:args=>first.idempotencyKey.findFirst(args)
      }};
      assert.deepEqual(await f.call(lost),{kind:"reconciliation-required"});
      const before=await f.receipt();
      assert.equal(before.isLocked,true);
      assert.deepEqual(await f.call(second),recoveryOk);
      assert.deepEqual(await f.receipt(),before);
    });
    assert.equal(await first.wallet.count(),0);
    assert.equal(await first.financialTransaction.count(),0);
    assert.equal(await first.payrollPayment.count(),0);
    if (failures.length) throw new Error("AUTH003 contracts failed: " + failures.join(", "));
    console.log("TAD_AUTH003_RESERVATION_PASS");
    console.log("TAD_AUTH005_CORRELATED_RECOVERY_PASS");
    console.log("TAD_AUTH007_ATOMIC_LINK_PASS");
    console.log("TAD_AUTH008_CLAIMS_PREPARATION_PASS");
    console.log("TAD_AUTH009_CLAIMS_STAGING_PASS");
    console.log("TAD_AUTH012_ATOMIC_CLASSIFICATION_PASS");
    console.log("TAD_AUTH013_CLASSIFIED_ADMISSION_PASS");
    console.log("TAD_AUTH014_CLASSIFIED_WRITER_PASS");
  } finally {
    const disconnected = await Promise.allSettled(clients.map(client => client.$disconnect()));
    try {
      await docker(["stop", "--time", "10", container], 20000);
    } catch (error) {
      if (!error.stderr?.includes("No such container")) {
        await docker(["rm", "-f", container]);
        throw error;
      }
    }
    fs.rmdirSync(socket);
    fs.rmdirSync(directory);
    for (const result of disconnected) if (result.status === "rejected") throw result.reason;
  }
}

if (process.platform !== "linux" || process.argv.length !== 3 ||
    process.argv[2] !== "--isolated-docker") {
  console.error("Refused: use --isolated-docker on Linux with a fresh fixture");
  process.exitCode = 2;
} else {
  verify().catch(error => {
    console.error("TAD_AUTH003_RESERVATION_FAIL:", error.message);
    process.exitCode = 1;
  });
}
