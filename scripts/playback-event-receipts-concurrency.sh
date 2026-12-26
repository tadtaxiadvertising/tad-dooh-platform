#!/usr/bin/env bash
set -euo pipefail
name="$1"
[[ "$name" =~ ^tad-pop-receipt-[0-9]+-[0-9]+$ ]]
db=tad_pop_receipt_fixture
sql() { docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
named() { local label="$1"; shift; docker exec -e PGAPPNAME="$label" "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"; }
test "$(sql -Atc "SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text")" = "$db:true"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
await_event() {
  local label="$1" predicate="$2"
  for trial in $(seq 1 50); do
    if test "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE application_name='$label' AND $predicate")" = 1; then return 0; fi
    sleep 0.1
  done
  echo "Required lock observation absent: $label" >&2
  return 1
}
d=00000000-0000-4000-8000-000000000001
e=10000000-0000-4000-8000-000000000004
a="SELECT public.fixture_receive_playback('$d',1,'$e','archived-video','END',1700000000123,NULL,NULL);"
named fixture_receipt_first -Atc "BEGIN; $a SELECT pg_sleep(7); COMMIT;" > "$tmp/first" &
first=$!
await_event fixture_receipt_first "wait_event='PgSleep'"
named fixture_receipt_retry -Atc "SET lock_timeout='15s'; $a" > "$tmp/retry" &
second=$!
await_event fixture_receipt_retry "wait_event_type='Lock'"
wait "$first"
wait "$second"
grep -qx RECEIVED_NEW "$tmp/first"
grep -qx RECEIVED_REPLAY "$tmp/retry"
test "$(sql -Atc "SELECT count(*) FROM public.playback_event_receipts")" = 3
test "$(sql -Atc "SELECT count(*) FROM public.playback_events")" = 0
# A committed event cannot be recreated under another generation.
sql -c "UPDATE public.device_credential_authority SET generation=2,revoked_at=clock_timestamp() WHERE device_row_id='$d'"
test "$(sql -Atc "$a")" = DENIED
sql -c "UPDATE public.device_credential_authority SET generation=3,revoked_at=NULL WHERE device_row_id='$d'"
test "$(sql -Atc "SELECT public.fixture_receive_playback('$d',3,'$e','archived-video','END',1700000000123,NULL,NULL);")" = CONFLICT
test "$(sql -Atc "SELECT count(*) FROM public.playback_event_receipts")" = 3
test "$(sql -Atc "SELECT count(*) FROM public.playback_events")" = 0
echo TAD_POP_DURABLE_RECEIPT_CONCURRENCY_PASS
