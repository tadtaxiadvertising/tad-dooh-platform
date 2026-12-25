-- Fixture-only contract. Run after auth-subject-registry.sql on a disposable DB.
\set ON_ERROR_STOP on

DO $test$
BEGIN
  IF current_database() <> 'tad_auth011_registry_fixture' THEN
    RAISE EXCEPTION 'Refusing non-fixture database';
  END IF;
END
$test$;

CREATE FUNCTION pg_temp.expect_failure(statement text, expected text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $test$
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> expected THEN RAISE; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Expected SQLSTATE %, but operation succeeded', expected;
END
$test$;

INSERT INTO public.auth_subject_registry(auth_subject, origin, registration_correlation)
VALUES ('00000000-0000-4000-8000-000000000011', 'DRIVER_REGISTRATION', repeat('a',64));

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.auth_subject_registry
    WHERE auth_subject = '00000000-0000-4000-8000-000000000011'
      AND state = 'PENDING' AND entity_id IS NULL
  ) THEN RAISE EXCEPTION 'Missing pending classification'; END IF;
END
$test$;
\echo PASS AUTH011 pending classification

SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin)
    VALUES ('00000000-0000-4000-8000-000000000012','DRIVER_REGISTRATION')$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
    VALUES ('00000000-0000-4000-8000-000000000012','DRIVER_REGISTRATION','invalid')$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
    VALUES ('00000000-0000-4000-8000-000000000012','ADMIN',repeat('b',64))$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,state)
    VALUES ('00000000-0000-4000-8000-000000000012','ADVERTISER','BOUND')$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,entity_id)
    VALUES ('00000000-0000-4000-8000-000000000012','ADVERTISER','entity-1')$$,'23514');
\echo PASS AUTH011 invalid classification and state constraints

SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
    VALUES ('00000000-0000-4000-8000-000000000012','DRIVER_REGISTRATION',repeat('a',64))$$,'23505');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin)
    VALUES ('00000000-0000-4000-8000-000000000011','ADMIN')$$,'23505');
\echo PASS AUTH011 subject and correlation uniqueness

SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET origin='ADMIN', registration_correlation=NULL
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET registration_correlation=repeat('b',64)
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET auth_subject='00000000-0000-4000-8000-000000000012'
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
\echo PASS AUTH011 immutable subject origin and correlation

BEGIN;
UPDATE public.auth_subject_registry SET state='BOUND',entity_id='fixture-driver'
WHERE auth_subject='00000000-0000-4000-8000-000000000011';
ROLLBACK;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.auth_subject_registry
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'
      AND state='PENDING' AND entity_id IS NULL)
  THEN RAISE EXCEPTION 'Rollback did not preserve pending state'; END IF;
END
$test$;
UPDATE public.auth_subject_registry SET state='BOUND',entity_id='fixture-driver'
WHERE auth_subject='00000000-0000-4000-8000-000000000011';
DO $test$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.auth_subject_registry
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'
      AND state='BOUND' AND entity_id='fixture-driver')
  THEN RAISE EXCEPTION 'Missing bound state'; END IF;
END
$test$;
\echo PASS AUTH011 transaction rollback and binding

SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET entity_id='other-driver'
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET state='PENDING',entity_id=NULL
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
UPDATE public.auth_subject_registry SET state='REVOKED'
WHERE auth_subject='00000000-0000-4000-8000-000000000011';
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET state='BOUND'
    WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id)
    VALUES ('00000000-0000-4000-8000-000000000012','DRIVER_REGISTRATION',repeat('b',64),'BOUND','fixture-driver')$$,'23505');
SELECT pg_temp.expect_failure(
  $$DELETE FROM public.auth_subject_registry WHERE auth_subject='00000000-0000-4000-8000-000000000011'$$,'23514');
SELECT pg_temp.expect_failure($$TRUNCATE public.auth_subject_registry$$,'23514');
\echo PASS AUTH011 revocation tombstone and no destructive operations

DO $test$
DECLARE
  principal text;
  privilege text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.auth_subject_registry'::regclass)
  THEN RAISE EXCEPTION 'RLS not enabled'; END IF;
  FOREACH principal IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH privilege IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
      IF has_table_privilege(principal,'public.auth_subject_registry',privilege)
      THEN RAISE EXCEPTION 'Unexpected table privilege % %',principal,privilege; END IF;
    END LOOP;
    IF has_function_privilege(principal,'public.auth_subject_registry_preserve()','EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected function privilege %',principal; END IF;
  END LOOP;
  IF (SELECT prosecdef FROM pg_proc WHERE oid='public.auth_subject_registry_preserve()'::regprocedure)
  THEN RAISE EXCEPTION 'Unexpected SECURITY DEFINER'; END IF;
END
$test$;
\echo PASS AUTH011 RLS and privilege catalog

SET ROLE anon;
SELECT pg_temp.expect_failure($$SELECT * FROM public.auth_subject_registry$$,'42501');
RESET ROLE;
SET ROLE authenticated;
SELECT pg_temp.expect_failure($$SELECT * FROM public.auth_subject_registry$$,'42501');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin)
    VALUES ('00000000-0000-4000-8000-000000000013','ADMIN')$$,'42501');
SELECT pg_temp.expect_failure($$UPDATE public.auth_subject_registry SET state='BOUND'$$,'42501');
SELECT pg_temp.expect_failure($$DELETE FROM public.auth_subject_registry$$,'42501');
RESET ROLE;
SET ROLE service_role;
SELECT pg_temp.expect_failure($$SELECT * FROM public.auth_subject_registry$$,'42501');
RESET ROLE;
\echo PASS AUTH011 denied API role operations

-- Simulate an accidental read grant. RLS must still deny non-owner rows.
BEGIN;
GRANT SELECT ON public.auth_subject_registry TO authenticated;
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.auth_subject_registry)
  THEN RAISE EXCEPTION 'RLS allowed rows after accidental grant'; END IF;
END
$test$;
ROLLBACK;
\echo PASS AUTH011 RLS defense in depth

DO $test$
BEGIN
  IF (SELECT count(*) FROM public.auth_subject_registry) <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.auth_subject_registry
      WHERE state='REVOKED' AND entity_id='fixture-driver'
  ) THEN RAISE EXCEPTION 'Unexpected final fixture state'; END IF;
END
$test$;
-- Correlated advertiser classification must be immutable, globally unique
-- and distinguishable from explicitly reconciled legacy enrollment.
BEGIN;
INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id,original_campaign_id)
VALUES ('00000000-0000-4000-8000-000000000031','ADVERTISER',repeat('d',64),'BOUND','fixture-advertiser','00000000-0000-4000-8000-000000000051');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET registration_correlation=NULL
    WHERE auth_subject='00000000-0000-4000-8000-000000000031'$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
    VALUES ('00000000-0000-4000-8000-000000000032','DRIVER_REGISTRATION',repeat('d',64))$$,'23505');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation)
    VALUES ('00000000-0000-4000-8000-000000000032','ADVERTISER','invalid')$$,'23514');
INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id)
VALUES ('00000000-0000-4000-8000-000000000033','ADVERTISER','BOUND','legacy-advertiser');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET registration_correlation=repeat('e',64)
    WHERE auth_subject='00000000-0000-4000-8000-000000000033'$$,'23514');
ROLLBACK;
\echo PASS AUTH015 advertiser immutable correlation and legacy separation
-- New binding is immutable even if a receipt is later replaced.
BEGIN;
INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id,reviewed_request_hash,original_campaign_id)
VALUES ('00000000-0000-4000-8000-000000000041','ADVERTISER',repeat('1',64),'BOUND','v2-advertiser','v2:fixture:'||repeat('b',64),'00000000-0000-4000-8000-000000000052');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET reviewed_request_hash=NULL
    WHERE auth_subject='00000000-0000-4000-8000-000000000041'$$,'23514');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET reviewed_request_hash='v2:fixture:'||repeat('c',64)
    WHERE auth_subject='00000000-0000-4000-8000-000000000041'$$,'23514');
INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id,original_campaign_id)
VALUES ('00000000-0000-4000-8000-000000000042','ADVERTISER',repeat('d',64),'BOUND','v1-advertiser','00000000-0000-4000-8000-000000000053');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET reviewed_request_hash='v2:fixture:'||repeat('b',64)
    WHERE auth_subject='00000000-0000-4000-8000-000000000042'$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,reviewed_request_hash)
    VALUES ('00000000-0000-4000-8000-000000000043','DRIVER_REGISTRATION',repeat('e',64),'v2:fixture:'||repeat('b',64))$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,reviewed_request_hash)
    VALUES ('00000000-0000-4000-8000-000000000043','ADVERTISER','v2:fixture:'||repeat('b',64))$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,reviewed_request_hash)
    VALUES ('00000000-0000-4000-8000-000000000043','ADVERTISER',repeat('e',64),'v2:fixture:invalid')$$,'23514');
ROLLBACK;
\echo PASS AUTH015 reviewed binding immutable and restricted to correlated advertisers
BEGIN;
INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id,original_campaign_id)
VALUES ('00000000-0000-4000-8000-000000000061','ADVERTISER',repeat('2',64),'BOUND','historical-advertiser','00000000-0000-4000-8000-000000000071');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET original_campaign_id=NULL
    WHERE auth_subject='00000000-0000-4000-8000-000000000061'$$,'23514');
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET original_campaign_id='00000000-0000-4000-8000-000000000072'
    WHERE auth_subject='00000000-0000-4000-8000-000000000061'$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id)
    VALUES ('00000000-0000-4000-8000-000000000062','ADVERTISER',repeat('3',64),'BOUND','missing-campaign')$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,registration_correlation,state,entity_id,original_campaign_id)
    VALUES ('00000000-0000-4000-8000-000000000062','ADVERTISER',repeat('3',64),'BOUND','duplicate-campaign','00000000-0000-4000-8000-000000000071')$$,'23505');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id,original_campaign_id)
    VALUES ('00000000-0000-4000-8000-000000000062','ADMIN','BOUND','fixture-admin','00000000-0000-4000-8000-000000000072')$$,'23514');
SELECT pg_temp.expect_failure(
  $$INSERT INTO public.auth_subject_registry(auth_subject,origin,state,entity_id,original_campaign_id)
    VALUES ('00000000-0000-4000-8000-000000000062','ADVERTISER','BOUND','legacy-fixture','00000000-0000-4000-8000-000000000072')$$,'23514');
UPDATE public.auth_subject_registry SET state='REVOKED'
WHERE auth_subject='00000000-0000-4000-8000-000000000061';
SELECT pg_temp.expect_failure(
  $$UPDATE public.auth_subject_registry SET original_campaign_id=NULL
    WHERE auth_subject='00000000-0000-4000-8000-000000000061'$$,'23514');
ROLLBACK;
\echo PASS AUTH015 immutable unique original campaign evidence retained after revocation
\echo TAD_AUTH011_REGISTRY_SQL_PASS
