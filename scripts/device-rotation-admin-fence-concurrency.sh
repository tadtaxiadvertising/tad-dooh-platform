#!/usr/bin/env bash
set -euo pipefail
name="$1"
db=tad_device_credential_fixture
sql() { docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
named() {
  local label="$1"
  shift
  docker exec -e PGAPPNAME="$label" "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
await_event() {
  local label="$1" predicate="$2"
  for trial in $(seq 1 60); do
    if test "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='$label' AND $predicate")" = 1; then return 0; fi
    sleep 0.1
  done
  echo "Expected fixture lock observation missing: $label" >&2
  return 1
}
call_a="SELECT public.fixture_rotate_classified_admin('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','fixture-driver-a',repeat('a',64));"
call_b="SELECT public.fixture_rotate_classified_admin('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','fixture-driver-a',repeat('b',64));"
# Revocation wins: rotation waits for the registry lock and rechecks state.
named fixture_revoke_first -Atc "BEGIN; UPDATE public.auth_subject_registry SET state='REVOKED' WHERE auth_subject='30000000-0000-4000-8000-000000000001'; SELECT pg_sleep(5); COMMIT;" > "$tmp/revoke-first" &
first=$!
await_event fixture_revoke_first "wait_event='PgSleep'"
named fixture_rotate_wait -Atc "SET lock_timeout='15s'; $call_a" > "$tmp/rotate-wait" &
second=$!
await_event fixture_rotate_wait "wait_event_type='Lock'"
wait "$first"
wait "$second"
grep -qx DENIED "$tmp/rotate-wait"
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt")" = 2
test "$(sql -Atc "SELECT generation FROM public.device_credential_authority")" = 20
echo TAD_DEVICE_ADMIN_REVOCATION_FIRST_PASS

# Rotation wins: concurrent revocation waits until the authorized commit.
named fixture_rotate_first -Atc "BEGIN; $call_b SELECT pg_sleep(5); COMMIT;" > "$tmp/rotate-first" &
first=$!
await_event fixture_rotate_first "wait_event='PgSleep'"
named fixture_revoke_wait -Atc "SET lock_timeout='15s'; UPDATE public.auth_subject_registry SET state='REVOKED' WHERE auth_subject='30000000-0000-4000-8000-000000000002';" > "$tmp/revoke-wait" &
second=$!
await_event fixture_revoke_wait "wait_event_type='Lock'"
wait "$first"
wait "$second"
grep -qx COMMITTED_NEW "$tmp/rotate-first"
test "$(sql -Atc "$call_b")" = DENIED
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt WHERE request_id='40000000-0000-4000-8000-000000000002' AND generation=21")" = 1
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt")" = 3
test "$(sql -Atc "SELECT generation FROM public.device_credential_authority")" = 21
echo TAD_DEVICE_ADMIN_ROTATION_FIRST_PASS
