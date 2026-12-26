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
named fixture_possession_first -Atc "BEGIN; SELECT public.fixture_possession_call(); SELECT pg_sleep(5); COMMIT;" > "$tmp/first" &
first=$!
await_event fixture_possession_first "wait_event='PgSleep'"
named fixture_possession_retry -Atc "SET lock_timeout='15s'; SELECT public.fixture_possession_call();" > "$tmp/retry" &
second=$!
await_event fixture_possession_retry "wait_event_type='Lock'"
wait "$first"
wait "$second"
grep -qx COMMITTED_NEW "$tmp/first"
grep -qx COMMITTED_REPLAY "$tmp/retry"
test "$(sql -Atc "SELECT count(*) FROM public.fixture_possession_challenge WHERE consumed_at IS NOT NULL")" = 1
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt WHERE generation=22")" = 1
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt")" = 4
test "$(sql -Atc "SELECT generation FROM public.device_credential_authority")" = 22
sql -c "UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-hardware'; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='fixture-hardware';"
test "$(sql -Atc "SELECT public.fixture_possession_call()")" = DENIED
test "$(sql -Atc "SELECT generation FROM public.device_credential_authority WHERE revoked_at IS NOT NULL")" = 24
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt")" = 4
echo TAD_DEVICE_POSSESSION_CONSUMPTION_CONCURRENCY_PASS
