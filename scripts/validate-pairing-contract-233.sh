#!/usr/bin/env bash
set -euo pipefail
name="tad-233-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run -d --network none --name "$name" -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93 >/dev/null
sql() { docker exec -i "$name" psql -X -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 "$@"; }
ready=0
for i in $(seq 1 40); do
  if sql -Atc 'SELECT 1' 2>/dev/null | grep -qx 1; then ready=1; break; fi
  sleep 1
done
test "$ready" = 1
sql <<'SQL'
CREATE TABLE hardware (id text PRIMARY KEY, authorized_driver text NOT NULL, owner text, CHECK (owner IS NULL OR owner=authorized_driver));
CREATE TABLE challenge (id text PRIMARY KEY, hardware_id text NOT NULL REFERENCES hardware, driver text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz);
CREATE TABLE audit (challenge_id text PRIMARY KEY REFERENCES challenge, hardware_id text NOT NULL REFERENCES hardware, driver text NOT NULL);
CREATE FUNCTION pair(p_challenge text,p_hardware text,p_driver text) RETURNS boolean LANGUAGE plpgsql AS
$pairing$
BEGIN
  PERFORM 1 FROM hardware WHERE id=p_hardware AND authorized_driver=p_driver AND owner IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE challenge SET consumed_at=clock_timestamp()
    WHERE id=p_challenge AND hardware_id=p_hardware AND driver=p_driver
    AND consumed_at IS NULL AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE hardware SET owner=p_driver WHERE id=p_hardware;
  INSERT INTO audit VALUES (p_challenge,p_hardware,p_driver);
  RETURN true;
END
$pairing$;
INSERT INTO hardware VALUES ('h1','d1',NULL),('h2','d1',NULL),('h3','d1',NULL);
INSERT INTO challenge VALUES
  ('c1','h1','d1',clock_timestamp()+interval '5 minutes',NULL),
  ('expired','h1','d1',clock_timestamp()-interval '1 second',NULL),
  ('rollback','h2','d1',clock_timestamp()+interval '5 minutes',NULL),
  ('race','h3','d1',clock_timestamp()+interval '5 minutes',NULL);
DO
$pairing$ BEGIN
  IF pair('c1','h1','d2') OR pair('c1','h2','d1') OR pair('expired','h1','d1') THEN RAISE EXCEPTION 'invalid pairing accepted'; END IF;
  IF NOT pair('c1','h1','d1') THEN RAISE EXCEPTION 'valid pairing rejected'; END IF;
  IF pair('c1','h1','d1') THEN RAISE EXCEPTION 'replay accepted'; END IF;
  IF (SELECT count(*) FROM audit)<>1 THEN RAISE EXCEPTION 'audit mismatch'; END IF;
END
$pairing$;
BEGIN;
DO
$rollback$
BEGIN
  IF pair('rollback','h2','d1') IS DISTINCT FROM true THEN RAISE EXCEPTION 'base rollback setup failed'; END IF;
END
$rollback$;
ROLLBACK;
DO
$pairing$ BEGIN
  IF EXISTS(SELECT FROM hardware WHERE id='h2' AND owner IS NOT NULL) OR EXISTS(SELECT FROM challenge WHERE id='rollback' AND consumed_at IS NOT NULL) OR EXISTS(SELECT FROM audit WHERE challenge_id='rollback') THEN RAISE EXCEPTION 'partial rollback'; END IF;
END
$pairing$;
SQL
sql -Atc "BEGIN; SELECT pair('race','h3','d1'); SELECT pg_sleep(5); COMMIT;" > /tmp/tad233-first.log &
first=$!
observed=0
for i in $(seq 1 40); do
  if [ "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'BEGIN; SELECT pair(%' AND wait_event='PgSleep'")" = 1 ]; then observed=1; break; fi
  sleep 0.1
done
test "$observed" = 1
sql -Atc "SET lock_timeout='15s'; SELECT pair('race','h3','d1');" > /tmp/tad233-second.log &
second=$!
observed=0
for i in $(seq 1 30); do
  if [ "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SET lock_timeout=%SELECT pair(%' AND wait_event_type='Lock'")" = 1 ]; then observed=1; break; fi
  sleep 0.1
done
test "$observed" = 1
wait "$first"
wait "$second"
grep -qx t /tmp/tad233-first.log
grep -qx f /tmp/tad233-second.log
test "$(sql -Atc "SELECT count(*) FROM audit WHERE challenge_id='race'")" = 1
echo TAD_233_PAIRING_TRANSACTION_PASS
sql <<'SQL'
ALTER TABLE hardware ADD COLUMN generation bigint NOT NULL DEFAULT 1;
ALTER TABLE hardware ADD COLUMN revoked boolean NOT NULL DEFAULT false;
CREATE TABLE pairing_receipt (challenge_id text PRIMARY KEY REFERENCES audit, hardware_id text NOT NULL REFERENCES hardware, driver text NOT NULL, fingerprint text NOT NULL, generation bigint NOT NULL);
CREATE FUNCTION pair_receipt(c text,h text,d text,f text) RETURNS text LANGUAGE plpgsql AS
$receipt$
DECLARE current_h hardware%ROWTYPE; saved pairing_receipt%ROWTYPE;
BEGIN
  IF f IS NULL OR length(f)<>64 OR f !~ '^[0-9a-f]+$' THEN RETURN 'DENIED'; END IF;
  SELECT * INTO current_h FROM hardware WHERE id=h AND authorized_driver=d FOR UPDATE;
  IF NOT FOUND OR current_h.revoked THEN RETURN 'DENIED'; END IF;
  SELECT * INTO saved FROM pairing_receipt WHERE challenge_id=c;
  IF FOUND THEN
    IF saved.hardware_id=h AND saved.driver=d AND saved.fingerprint=f AND saved.generation=current_h.generation AND current_h.owner=d THEN RETURN 'COMMITTED'; END IF;
    RETURN 'DENIED';
  END IF;
  IF NOT pair(c,h,d) THEN RETURN 'DENIED'; END IF;
  INSERT INTO pairing_receipt VALUES(c,h,d,f,current_h.generation);
  RETURN 'COMMITTED';
END
$receipt$;
INSERT INTO hardware(id,authorized_driver) VALUES ('h4','d1'),('h5','d1');
INSERT INTO challenge VALUES ('receipt','h4','d1',clock_timestamp()+interval '5 minutes',NULL),('receipt-rollback','h5','d1',clock_timestamp()+interval '5 minutes',NULL);
DO
$receipt$
BEGIN
  IF pair_receipt('receipt','h4','d1',repeat('a',64)) IS DISTINCT FROM 'COMMITTED' THEN RAISE EXCEPTION 'initial receipt failed'; END IF;
  IF pair_receipt('receipt','h4','d1',repeat('a',64)) IS DISTINCT FROM 'COMMITTED' THEN RAISE EXCEPTION 'lost ACK recovery failed'; END IF;
  IF pair_receipt('receipt','h4','d2',repeat('a',64)) IS DISTINCT FROM 'DENIED' OR pair_receipt('receipt','h4','d1',repeat('b',64)) IS DISTINCT FROM 'DENIED' OR pair_receipt('receipt','h5','d1',repeat('a',64)) IS DISTINCT FROM 'DENIED' THEN RAISE EXCEPTION 'receipt scope mismatch accepted'; END IF;
  IF (SELECT count(*) FROM pairing_receipt)<>1 OR (SELECT count(*) FROM audit WHERE challenge_id='receipt')<>1 THEN RAISE EXCEPTION 'duplicate receipt'; END IF;
  UPDATE hardware SET generation=generation+1 WHERE id='h4';
  IF pair_receipt('receipt','h4','d1',repeat('a',64)) IS DISTINCT FROM 'DENIED' THEN RAISE EXCEPTION 'stale generation accepted'; END IF;
  UPDATE hardware SET generation=generation-1 WHERE id='h4';
  IF pair_receipt('receipt','h4','d1',repeat('a',64)) IS DISTINCT FROM 'COMMITTED' THEN RAISE EXCEPTION 'revocation fixture not valid'; END IF;
  UPDATE hardware SET revoked=true WHERE id='h4';
  IF pair_receipt('receipt','h4','d1',repeat('a',64)) IS DISTINCT FROM 'DENIED' THEN RAISE EXCEPTION 'revoked receipt accepted'; END IF;
END
$receipt$;
BEGIN;
DO
$receipt$
BEGIN
  IF pair_receipt('receipt-rollback','h5','d1',repeat('a',64)) IS DISTINCT FROM 'COMMITTED' THEN RAISE EXCEPTION 'rollback setup failed'; END IF;
END
$receipt$;
ROLLBACK;
DO
$receipt$
BEGIN
  IF EXISTS(SELECT FROM pairing_receipt WHERE challenge_id='receipt-rollback') OR EXISTS(SELECT FROM audit WHERE challenge_id='receipt-rollback') OR EXISTS(SELECT FROM hardware WHERE id='h5' AND owner IS NOT NULL) OR EXISTS(SELECT FROM challenge WHERE id='receipt-rollback' AND consumed_at IS NOT NULL) THEN RAISE EXCEPTION 'receipt rollback incomplete'; END IF;
END
$receipt$;
SQL
echo TAD_233_PAIRING_RECEIPT_PASS
sql -c "INSERT INTO hardware(id,authorized_driver) VALUES ('h6','d1'); INSERT INTO challenge VALUES ('receipt-race','h6','d1',clock_timestamp()+interval '5 minutes',NULL);"
sql -Atc "BEGIN; SELECT pair_receipt('receipt-race','h6','d1',repeat('a',64)); SELECT pg_sleep(5); COMMIT;" > /tmp/tad233-receipt-first.log &
first=$!
observed=0
for i in $(seq 1 40); do
  if [ "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'BEGIN; SELECT pair_receipt(%' AND wait_event='PgSleep'")" = 1 ]; then observed=1; break; fi
  sleep 0.1
done
test "$observed" = 1
sql -Atc "SET lock_timeout='15s'; SELECT pair_receipt('receipt-race','h6','d1',repeat('a',64));" > /tmp/tad233-receipt-second.log &
second=$!
observed=0
for i in $(seq 1 30); do
  if [ "$(sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE query LIKE 'SET lock_timeout=%SELECT pair_receipt(%' AND wait_event_type='Lock'")" = 1 ]; then observed=1; break; fi
  sleep 0.1
done
test "$observed" = 1
wait "$first"
wait "$second"
grep -qx COMMITTED /tmp/tad233-receipt-first.log
grep -qx COMMITTED /tmp/tad233-receipt-second.log
test "$(sql -Atc "SELECT count(*) FROM pairing_receipt WHERE challenge_id='receipt-race' AND hardware_id='h6' AND driver='d1'")" = 1
test "$(sql -Atc "SELECT count(*) FROM audit WHERE challenge_id='receipt-race'")" = 1
test "$(sql -Atc "SELECT count(*) FROM hardware WHERE id='h6' AND owner='d1'")" = 1
test "$(sql -Atc "SELECT count(*) FROM challenge WHERE id='receipt-race' AND consumed_at IS NOT NULL")" = 1
echo TAD_233_PAIRING_RECEIPT_CONCURRENCY_PASS
