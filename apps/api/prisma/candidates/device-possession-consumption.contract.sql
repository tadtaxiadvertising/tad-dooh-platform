-- Disposable SQL atomicity fixture; no cryptographic verification in SQL.
-- Run after the classified-admin concurrency fixture.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;

CREATE TABLE public.fixture_possession_challenge (
  challenge_id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE REFERENCES public.fixture_rotation_approval(request_id) ON DELETE RESTRICT,
  nonce_hash text NOT NULL UNIQUE CHECK (nonce_hash ~ '^[0-9a-f]{64}$'),
  key_fingerprint text NOT NULL CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
  transcript_hash text NOT NULL CHECK (transcript_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (consumed_at IS NULL OR consumed_at < expires_at)
);
ALTER TABLE public.fixture_possession_challenge ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_possession_challenge FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;

-- Synthetic approved request fields are immutable once created.
CREATE TRIGGER fixture_approval_immutable BEFORE UPDATE OR DELETE ON public.fixture_rotation_approval
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_approval_no_truncate BEFORE TRUNCATE ON public.fixture_rotation_approval
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

CREATE FUNCTION public.fixture_preserve_possession_challenge()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
BEGIN
  IF TG_OP<>'UPDATE' THEN
    RAISE EXCEPTION 'Challenge history cannot be removed' USING ERRCODE='23514';
  END IF;
  IF NEW.challenge_id IS DISTINCT FROM OLD.challenge_id
     OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.nonce_hash IS DISTINCT FROM OLD.nonce_hash
     OR NEW.key_fingerprint IS DISTINCT FROM OLD.key_fingerprint
     OR NEW.transcript_hash IS DISTINCT FROM OLD.transcript_hash
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
  THEN RAISE EXCEPTION 'Invalid challenge transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER fixture_challenge_preserve BEFORE UPDATE OR DELETE ON public.fixture_possession_challenge
FOR EACH ROW EXECUTE FUNCTION public.fixture_preserve_possession_challenge();
CREATE TRIGGER fixture_challenge_no_truncate BEFORE TRUNCATE ON public.fixture_possession_challenge
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_preserve_possession_challenge();

-- The fingerprint/transcript inputs represent a TRUSTED verifier output only.
-- The fixture does not perform signature verification or prove key enrollment.
-- No application or client role can invoke this wrapper.
CREATE FUNCTION public.fixture_consume_verified_possession(
  p_challenge uuid,p_request uuid,p_subject uuid,p_entity uuid,p_device uuid,
  p_driver text,p_request_hash text,p_fingerprint text,p_transcript text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $consume$
DECLARE
  challenge public.fixture_possession_challenge%ROWTYPE;
  decision text;
  committed_time timestamptz;
BEGIN
  -- Challenge lock serializes this fixture's first-use/retry operations.
  -- No other fixture writer acquires it after actor/device locks.
  SELECT * INTO challenge FROM public.fixture_possession_challenge
  WHERE challenge_id=p_challenge FOR UPDATE;
  IF NOT FOUND OR challenge.request_id IS DISTINCT FROM p_request
     OR challenge.key_fingerprint IS DISTINCT FROM p_fingerprint
     OR challenge.transcript_hash IS DISTINCT FROM p_transcript
     OR challenge.expires_at<=clock_timestamp()
  THEN RETURN 'DENIED'; END IF;

  -- All classified-admin, device, approval, generation and receipt checks
  -- still execute; a consumed nonce alone is never authorization.
  decision := public.fixture_rotate_classified_admin(
    p_subject,p_entity,p_request,p_device,p_driver,p_request_hash);
  IF decision='DENIED' THEN RETURN 'DENIED'; END IF;
  IF challenge.consumed_at IS NOT NULL THEN
    IF decision<>'COMMITTED_REPLAY' THEN
      RAISE EXCEPTION 'Consumed challenge without matching receipt' USING ERRCODE='23514';
    END IF;
    IF challenge.expires_at<=clock_timestamp() THEN RETURN 'DENIED'; END IF;
    RETURN 'COMMITTED_REPLAY';
  END IF;
  -- A receipt from an unrelated path must not retroactively consume a nonce.
  IF decision<>'COMMITTED_NEW' THEN
    RAISE EXCEPTION 'Rotation receipt exists without challenge consumption' USING ERRCODE='23514';
  END IF;
  committed_time := clock_timestamp();
  IF challenge.expires_at<=committed_time THEN
    RAISE EXCEPTION 'Challenge expired during rotation' USING ERRCODE='23514';
  END IF;
  UPDATE public.fixture_possession_challenge SET consumed_at=committed_time
  WHERE challenge_id=p_challenge AND consumed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Challenge consumption lost' USING ERRCODE='23514'; END IF;
  -- An AFTER UPDATE trigger can wait on the cross-device fingerprint
  -- reservation. Recheck the database clock after all statement triggers
  -- complete; an exception rolls back authority, receipt, consumption
  -- and reservation together. Never return DENIED after these writes.
  IF challenge.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'Challenge expired during reservation' USING ERRCODE='23514';
  END IF;
  RETURN 'COMMITTED_NEW';
END
$consume$;
REVOKE ALL ON FUNCTION public.fixture_consume_verified_possession(uuid,uuid,uuid,uuid,uuid,text,text,text,text),
  public.fixture_preserve_possession_challenge() FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;

-- The previous admin fence fixture ends at generation 21 with 3 receipts.
INSERT INTO public.users VALUES ('20000000-0000-4000-8000-000000000004','ADMIN');
INSERT INTO public.auth_subject_registry(auth_subject,origin,entity_id,state) VALUES
 ('30000000-0000-4000-8000-000000000004','ADMIN','20000000-0000-4000-8000-000000000004','BOUND');
INSERT INTO public.fixture_rotation_approval VALUES
 ('40000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','fixture-driver-a','30000000-0000-4000-8000-000000000004',repeat('d',64),21,clock_timestamp()+interval '10 minutes'),
 ('40000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000001','fixture-driver-a','30000000-0000-4000-8000-000000000004',repeat('e',64),21,clock_timestamp()+interval '10 minutes');
INSERT INTO public.fixture_possession_challenge(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at) VALUES
 ('50000000-0000-4000-8000-000000000004','40000000-0000-4000-8000-000000000004',repeat('1',64),repeat('2',64),repeat('3',64),clock_timestamp()+interval '5 minutes'),
 ('50000000-0000-4000-8000-000000000005','40000000-0000-4000-8000-000000000005',repeat('4',64),repeat('2',64),repeat('5',64),clock_timestamp()-interval '1 second');

-- Fixed synthetic helper for tests only; not a public adapter.
CREATE FUNCTION public.fixture_possession_call()
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $call$
 SELECT public.fixture_consume_verified_possession(
  '50000000-0000-4000-8000-000000000004','40000000-0000-4000-8000-000000000004',
  '30000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000001','fixture-driver-a',repeat('d',64),repeat('2',64),repeat('3',64))
$call$;
REVOKE ALL ON FUNCTION public.fixture_possession_call() FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;

DO $test$
DECLARE c constant uuid := '50000000-0000-4000-8000-000000000004';
DECLARE r constant uuid := '40000000-0000-4000-8000-000000000004';
DECLARE a constant uuid := '30000000-0000-4000-8000-000000000004';
DECLARE e constant uuid := '20000000-0000-4000-8000-000000000004';
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF public.fixture_consume_verified_possession(c,r,a,e,d,'fixture-driver-a',repeat('d',64),repeat('9',64),repeat('3',64))<>'DENIED'
     OR public.fixture_consume_verified_possession(c,r,a,e,d,'fixture-driver-a',repeat('d',64),repeat('2',64),repeat('9',64))<>'DENIED'
     OR public.fixture_consume_verified_possession(c,r,a,e,d,'other-driver',repeat('d',64),repeat('2',64),repeat('3',64))<>'DENIED'
     OR public.fixture_consume_verified_possession('50000000-0000-4000-8000-000000000005','40000000-0000-4000-8000-000000000005',a,e,d,'fixture-driver-a',repeat('e',64),repeat('2',64),repeat('5',64))<>'DENIED'
  THEN RAISE EXCEPTION 'Mismatched or expired challenge accepted'; END IF;
  IF EXISTS(SELECT 1 FROM public.fixture_possession_challenge WHERE consumed_at IS NOT NULL)
     OR (SELECT count(*) FROM public.fixture_rotation_receipt)<>3
  THEN RAISE EXCEPTION 'Denied proof changed history'; END IF;
  IF has_function_privilege('fixture_device_writer','public.fixture_possession_call()','EXECUTE')
     OR has_function_privilege('authenticated','public.fixture_consume_verified_possession(uuid,uuid,uuid,uuid,uuid,text,text,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Untrusted proof writer grant'; END IF;
END
$test$;
BEGIN;
DO $test$
BEGIN
  IF public.fixture_possession_call()<>'COMMITTED_NEW' THEN RAISE EXCEPTION 'Rollback setup failed'; END IF;
  IF (SELECT count(*) FROM public.fixture_possession_challenge WHERE consumed_at IS NOT NULL)<>1
  THEN RAISE EXCEPTION 'Challenge not consumed'; END IF;
END
$test$;
ROLLBACK;
DO $test$
BEGIN
  IF EXISTS(SELECT 1 FROM public.fixture_possession_challenge WHERE consumed_at IS NOT NULL)
     OR (SELECT count(*) FROM public.fixture_rotation_receipt)<>3
     OR (SELECT generation FROM public.device_credential_authority)<>21
  THEN RAISE EXCEPTION 'Partial challenge rollback'; END IF;
END
$test$;
\echo TAD_DEVICE_POSSESSION_CONSUMPTION_BASE_PASS
