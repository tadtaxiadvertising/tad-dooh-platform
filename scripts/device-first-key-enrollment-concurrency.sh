#!/usr/bin/env bash
set -euo pipefail
name="$1"
db=tad_device_credential_fixture
sql() { docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
named() { local label="$1"; shift; docker exec -e PGAPPNAME="$label" "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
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
a="SELECT public.fixture_first_key_call('60000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',repeat('a',64),repeat('1',64));"
b="SELECT public.fixture_first_key_call('60000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003',repeat('b',64),repeat('2',64));"
named fixture_enroll_first -Atc "BEGIN; $a SELECT pg_sleep(5); COMMIT;" > "$tmp/first" &
first=$!
await_event fixture_enroll_first "wait_event='PgSleep'"
named fixture_enroll_other -Atc "SET lock_timeout='15s'; $b" > "$tmp/other" &
second=$!
await_event fixture_enroll_other "wait_event_type='Lock'"
wait "$first"
wait "$second"
grep -qx COMMITTED_NEW "$tmp/first"
grep -qx DENIED "$tmp/other"
test "$(sql -Atc "$a")" = COMMITTED_REPLAY
test "$(sql -Atc "SELECT count(*) FROM public.fixture_first_key_receipt")" = 1
test "$(sql -Atc "SELECT count(*) FROM public.device_credential_authority WHERE device_row_id='00000000-0000-4000-8000-000000000003' AND generation=1 AND revoked_at IS NULL")" = 1
test "$(sql -Atc "SELECT public.fixture_first_key_call('60000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005',repeat('a',64),repeat('4',64));")" = DENIED
sql -c "UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='first-key-race'; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='first-key-race';"
test "$(sql -Atc "$a")" = DENIED
test "$(sql -Atc "$b")" = DENIED
test "$(sql -Atc "SELECT count(*) FROM public.device_credential_authority WHERE device_row_id='00000000-0000-4000-8000-000000000003' AND generation=3 AND revoked_at IS NOT NULL")" = 1
test "$(sql -Atc "SELECT count(*) FROM public.fixture_first_key_receipt")" = 1
echo TAD_DEVICE_FIRST_KEY_CONCURRENCY_PASS
