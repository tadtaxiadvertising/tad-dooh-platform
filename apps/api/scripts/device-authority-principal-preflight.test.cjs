const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildReport,collectEvidence } = require("./device-authority-principal-preflight.cjs");
const relations = [
  "public.auth_subject_registry","public.device_credential_authority","public.device_first_key_approval",
  "public.device_first_key_receipt","public.device_possession_challenge","public.device_rotation_approval",
  "public.device_rotation_receipt","public.devices","public.drivers","public.users",
];
const flags = ["rls_enabled","rls_forced","rls_active","owner_or_inherited_owner","can_select",
  "can_insert","can_update","can_delete","can_truncate","can_trigger","can_select_column",
  "can_insert_column","can_update_column"];
function fixture() {
  return relations.map(relation => {
    const present = ["public.devices","public.drivers","public.users"].includes(relation);
    return {
      relation,present,effective_role:"fixture_runtime",session_role:"fixture_runtime",
      bypass_rls:false,superuser:false,create_role:false,create_database:false,schema_create:false,
      ...Object.fromEntries(flags.map(flag => [flag,present?false:null])),
      untrusted_extra:"must-not-appear",
    };
  });
}
test("only the bounded static query and allowlisted metadata are returned",async () => {
  let calls = 0;
  const report = await collectEvidence({$queryRaw:async (strings,...values) => {
    calls++;
    assert.equal(values.length,0);
    assert.match(strings.join(""),/pg_catalog\.pg_roles/);
    assert.match(strings.join(""),/has_any_column_privilege/);
    assert.doesNotMatch(strings.join(""),/\b(INSERT INTO|UPDATE public|DELETE FROM|SET ROLE|ALTER TABLE)\b/i);
    return fixture();
  }});
  assert.equal(calls,1);
  assert.equal(report.status,"CATALOG_EVIDENCE_ONLY");
  assert.equal(report.deploymentAuthorized,false);
  assert.equal(report.relations.filter(r=>r.present).length,3);
  assert.equal(report.relations.filter(r=>!r.present).length,7);
  assert.doesNotMatch(JSON.stringify(report),/must-not-appear/);
});
test("missing or duplicated relations and inconsistent principal fail closed",() => {
  assert.throws(()=>buildReport(fixture().slice(1)),/INCOMPLETE/);
  const duplicate=fixture();
  duplicate[1]=duplicate[0];
  assert.throws(()=>buildReport(duplicate),/INVALID/);
  const inconsistent=fixture();
  inconsistent[1].effective_role="other";
  assert.throws(()=>buildReport(inconsistent),/INVALID/);
});
test("absent relations never imply a successful permission check",() => {
  const rows=fixture();
  rows[0].can_select=false;
  assert.throws(()=>buildReport(rows),/INVALID/);
});
test("bypass RLS and ownership are reported, not interpreted as deployment approval",() => {
  const rows=fixture().map(row=>({...row,bypass_rls:true}));
  rows[7].owner_or_inherited_owner=true;
  const report=buildReport(rows);
  assert.equal(report.bypass_rls,true);
  assert.equal(report.deploymentAuthorized,false);
  assert.equal(report.relations.find(r=>r.relation==="public.devices").owner_or_inherited_owner,true);
});
