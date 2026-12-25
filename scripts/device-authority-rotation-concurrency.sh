#!/usr/bin/env bash
set -euo pipefail
name="$1"
db=tad_device_credential_fixture
sql() { docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Match the five-argument contract, including the approved actor.
call="SELECT public.fixture_rotate_authority('10000000-0000-4000-8000-000000000004'::uuid,'00000000-0000-4000-8000-000000000001'::uuid,'fixture-driver-a'::text,'fixture-actor'::text,repeat('d',64));"
sql -Atc "BEGIN; $call SELECT pg_sleep(4); COMMIT;" > "$tmp/first" &
first=$!
observed=0
for trial in $(seq 1 60); do
  if test "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'BEGIN; SELECT public.fixture_rotate_authority(%' AND wait_event='PgSleep'")" = 1; then observed=1; break; fi
  sleep 0.1
done
test "$observed" = 1
sql -Atc "SET lock_timeout='15s'; $call" > "$tmp/second" &
second=$!
observed=0
for trial in $(seq 1 30); do
  if test "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SET lock_timeout=%SELECT public.fixture_rotate_authority(%' AND wait_event_type='Lock'")" = 1; then observed=1; break; fi
  sleep 0.1
done
test "$observed" = 1
wait "$first"
wait "$second"
grep -qx COMMITTED_NEW "$tmp/first"
grep -qx COMMITTED_REPLAY "$tmp/second"
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt WHERE generation=18")" = 1
test "$(sql -Atc "SELECT generation FROM public.device_credential_authority")" = 18
# A later suspension/reactivation fences the receipt. Replaying it cannot reissue.
sql -c "UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-hardware'; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='fixture-hardware';"
test "$(sql -Atc "$call")" = DENIED
test "$(sql -Atc "SELECT generation FROM public.device_credential_authority WHERE revoked_at IS NOT NULL")" = 20
test "$(sql -Atc "SELECT count(*) FROM public.fixture_rotation_receipt")" = 2
echo TAD_DEVICE_ROTATION_RECEIPT_CONCURRENCY_PASS
