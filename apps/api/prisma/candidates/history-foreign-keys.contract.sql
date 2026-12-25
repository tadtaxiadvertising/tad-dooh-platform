-- Disposable PostgreSQL rehearsal only. This is not a migration.
-- Reduced synthetic schema: physical relation names and key types, not full
-- production parity. No production rows, no Prisma runtime or player calls.
DO $guard$
BEGIN
  IF current_database() <> 'tad_history_fk_fixture'
     OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Refusing non-fixture database';
  END IF;
END
$guard$;

CREATE TABLE public.drivers (id text PRIMARY KEY);
CREATE TABLE public.devices (device_id text PRIMARY KEY);
CREATE TABLE public.wallets (
  id uuid PRIMARY KEY, driver_id_text_217 text NOT NULL UNIQUE,
  available_balance double precision NOT NULL
);
CREATE TABLE public.payroll_payments (
  id uuid PRIMARY KEY, driver_id text NOT NULL,
  amount double precision NOT NULL
);
CREATE TABLE public.playback_events (
  id uuid PRIMARY KEY, device_id text NOT NULL, event_type text NOT NULL
);

INSERT INTO public.drivers VALUES ('fixture-driver');
INSERT INTO public.devices VALUES ('fixture-device');
-- RED baseline: existing orphan rows accepted without the proposed constraints.
INSERT INTO public.wallets VALUES
  ('00000000-0000-4000-8000-000000000001','fixture-driver',100),
  ('00000000-0000-4000-8000-000000000002','legacy-driver',200);
INSERT INTO public.payroll_payments VALUES
  ('00000000-0000-4000-8000-000000000011','fixture-driver',150),
  ('00000000-0000-4000-8000-000000000012','legacy-driver',250);
INSERT INTO public.playback_events VALUES
  ('00000000-0000-4000-8000-000000000021','fixture-device','PLAY'),
  ('00000000-0000-4000-8000-000000000022','legacy-device','PLAY');
CREATE TEMP TABLE wallet_before AS TABLE public.wallets;
CREATE TEMP TABLE payroll_before AS TABLE public.payroll_payments;
CREATE TEMP TABLE playback_before AS TABLE public.playback_events;

CREATE FUNCTION pg_temp.expect_fk(statement text, expected_constraint text)
RETURNS void LANGUAGE plpgsql AS $test$
DECLARE actual_constraint text;
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS actual_constraint = CONSTRAINT_NAME;
    IF actual_constraint IS DISTINCT FROM expected_constraint THEN
      RAISE EXCEPTION 'Wrong constraint: expected %, got %',
        expected_constraint, actual_constraint;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Expected foreign key violation for %', expected_constraint;
END
$test$;

CREATE FUNCTION pg_temp.assert_history() RETURNS void LANGUAGE plpgsql AS $test$
BEGIN
  IF EXISTS (TABLE wallet_before EXCEPT ALL TABLE public.wallets)
     OR EXISTS (TABLE payroll_before EXCEPT ALL TABLE public.payroll_payments)
     OR EXISTS (TABLE playback_before EXCEPT ALL TABLE public.playback_events)
  THEN
    RAISE EXCEPTION 'Historical rows changed or lost';
  END IF;
END
$test$;

BEGIN;
SET LOCAL lock_timeout = '5s';

-- EXPAND rehearsal: preserve old rows, deny new invalid references.
ALTER TABLE public.wallets ADD CONSTRAINT fixture_wallet_driver_fk
  FOREIGN KEY (driver_id_text_217) REFERENCES public.drivers(id)
  ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE public.payroll_payments ADD CONSTRAINT fixture_payroll_driver_fk
  FOREIGN KEY (driver_id) REFERENCES public.drivers(id)
  ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;
ALTER TABLE public.playback_events ADD CONSTRAINT fixture_playback_device_fk
  FOREIGN KEY (device_id) REFERENCES public.devices(device_id)
  ON DELETE RESTRICT ON UPDATE RESTRICT NOT VALID;

SELECT pg_temp.assert_history();
DO $test$
BEGIN
  IF (SELECT count(*) FROM pg_constraint
      WHERE conname IN ('fixture_wallet_driver_fk','fixture_payroll_driver_fk',
                        'fixture_playback_device_fk')
      AND contype='f' AND NOT convalidated AND confdeltype='r' AND confupdtype='r') <> 3
  THEN RAISE EXCEPTION 'Expected three unvalidated RESTRICT constraints'; END IF;
END
$test$;

SELECT pg_temp.expect_fk(
  $$INSERT INTO public.wallets VALUES ('00000000-0000-4000-8000-000000000003','absent-driver',3)$$,
  'fixture_wallet_driver_fk');
SELECT pg_temp.expect_fk(
  $$INSERT INTO public.payroll_payments VALUES ('00000000-0000-4000-8000-000000000013','absent-driver',3)$$,
  'fixture_payroll_driver_fk');
SELECT pg_temp.expect_fk(
  $$INSERT INTO public.playback_events VALUES ('00000000-0000-4000-8000-000000000023','absent-device','PLAY')$$,
  'fixture_playback_device_fk');
SELECT pg_temp.expect_fk(
  $$UPDATE public.wallets SET driver_id_text_217='absent-driver' WHERE driver_id_text_217='fixture-driver'$$,
  'fixture_wallet_driver_fk');
SELECT pg_temp.expect_fk(
  $$UPDATE public.payroll_payments SET driver_id='absent-driver' WHERE driver_id='fixture-driver'$$,
  'fixture_payroll_driver_fk');
SELECT pg_temp.expect_fk(
  $$UPDATE public.playback_events SET device_id='absent-device' WHERE device_id='fixture-device'$$,
  'fixture_playback_device_fk');

-- Distinguish both driver constraints by independent parent rows.
INSERT INTO public.drivers VALUES ('wallet-only'), ('payroll-only');
INSERT INTO public.wallets VALUES ('00000000-0000-4000-8000-000000000004','wallet-only',400);
INSERT INTO public.payroll_payments VALUES ('00000000-0000-4000-8000-000000000014','payroll-only',450);
INSERT INTO public.playback_events VALUES ('00000000-0000-4000-8000-000000000024','fixture-device','PLAY');
SELECT pg_temp.expect_fk($$DELETE FROM public.drivers WHERE id='wallet-only'$$,'fixture_wallet_driver_fk');
SELECT pg_temp.expect_fk($$DELETE FROM public.drivers WHERE id='payroll-only'$$,'fixture_payroll_driver_fk');
SELECT pg_temp.expect_fk($$DELETE FROM public.devices WHERE device_id='fixture-device'$$,'fixture_playback_device_fk');
SELECT pg_temp.expect_fk($$UPDATE public.drivers SET id='renamed' WHERE id='wallet-only'$$,'fixture_wallet_driver_fk');
SELECT pg_temp.expect_fk($$UPDATE public.drivers SET id='renamed' WHERE id='payroll-only'$$,'fixture_payroll_driver_fk');
SELECT pg_temp.expect_fk($$UPDATE public.devices SET device_id='renamed' WHERE device_id='fixture-device'$$,'fixture_playback_device_fk');

-- CONTRACT must fail while any historical orphan remains.
SELECT pg_temp.expect_fk($$ALTER TABLE public.wallets VALIDATE CONSTRAINT fixture_wallet_driver_fk$$,'fixture_wallet_driver_fk');
SELECT pg_temp.expect_fk($$ALTER TABLE public.payroll_payments VALIDATE CONSTRAINT fixture_payroll_driver_fk$$,'fixture_payroll_driver_fk');
SELECT pg_temp.expect_fk($$ALTER TABLE public.playback_events VALIDATE CONSTRAINT fixture_playback_device_fk$$,'fixture_playback_device_fk');
SELECT pg_temp.assert_history();

-- Synthetic verified parent restoration ONLY. Not an instruction to create
-- placeholder production identities or devices; real reconciliation needs evidence.
INSERT INTO public.drivers VALUES ('legacy-driver');
INSERT INTO public.devices VALUES ('legacy-device');
ALTER TABLE public.wallets VALIDATE CONSTRAINT fixture_wallet_driver_fk;
ALTER TABLE public.payroll_payments VALIDATE CONSTRAINT fixture_payroll_driver_fk;
ALTER TABLE public.playback_events VALIDATE CONSTRAINT fixture_playback_device_fk;
DO $test$
BEGIN
  IF (SELECT count(*) FROM pg_constraint
      WHERE conname IN ('fixture_wallet_driver_fk','fixture_payroll_driver_fk',
                        'fixture_playback_device_fk') AND convalidated) <> 3
  THEN RAISE EXCEPTION 'Expected three validated constraints'; END IF;
END
$test$;
SELECT pg_temp.assert_history();
ROLLBACK;

-- Rollback removes the trial constraints and writes, not the baseline.
SELECT pg_temp.assert_history();
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN
      ('fixture_wallet_driver_fk','fixture_payroll_driver_fk','fixture_playback_device_fk'))
     OR (SELECT count(*) FROM public.wallets) <> 2
     OR (SELECT count(*) FROM public.payroll_payments) <> 2
     OR (SELECT count(*) FROM public.playback_events) <> 2
  THEN RAISE EXCEPTION 'Rollback did not restore baseline'; END IF;
END
$test$;
\echo TAD_HISTORY_FK_REHEARSAL_PASS
