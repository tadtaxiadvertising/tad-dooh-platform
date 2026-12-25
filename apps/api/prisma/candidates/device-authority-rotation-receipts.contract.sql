-- Fixture-only design experiment. Not a migration, issuer or production writer.
\ir device-authority-least-privilege.contract.sql

-- Restore the fixture permission deliberately revoked by the previous negative test.
GRANT UPDATE (generation) ON public.device_credential_authority TO fixture_fence_executor;

-- Synthetic approvals are pre-authorized by the fixture, never by request input.
CREATE TABLE public.fixture_rotation_approval (
  request_id uuid PRIMARY KEY,
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  driver_id text NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  actor_id text NOT NULL CHECK (length(actor_id)>0),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  expected_generation bigint NOT NULL CHECK (expected_generation>0),
  expires_at timestamptz NOT NULL
);
CREATE TABLE public.fixture_rotation_receipt (
  request_id uuid PRIMARY KEY REFERENCES public.fixture_rotation_approval(request_id) ON DELETE RESTRICT,
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  driver_id text NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  actor_id text NOT NULL,
  request_hash text NOT NULL,
  generation bigint NOT NULL CHECK (generation>0),
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(device_row_id,generation)
);
ALTER TABLE public.fixture_rotation_approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fixture_rotation_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_rotation_approval, public.fixture_rotation_receipt FROM PUBLIC, anon, authenticated, fixture_device_writer, fixture_fence_executor;
CREATE FUNCTION public.fixture_reject_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $immutable$
BEGIN
  RAISE EXCEPTION 'Receipt history is immutable' USING ERRCODE='23514';
END
$immutable$;
CREATE TRIGGER fixture_receipt_immutable BEFORE UPDATE OR DELETE ON public.fixture_rotation_receipt
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_receipt_no_truncate BEFORE TRUNCATE ON public.fixture_rotation_receipt
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

-- Fixture invokes as its privileged test principal. No runtime grants.
-- Caller actor must come from independent authenticated classification in a real adapter.
CREATE FUNCTION public.fixture_rotate_authority(p_request uuid,p_device uuid,p_driver text,p_actor text,p_hash text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $rotation$
DECLARE
  dev public.devices%ROWTYPE;
  approval public.fixture_rotation_approval%ROWTYPE;
  authority public.device_credential_authority%ROWTYPE;
  saved public.fixture_rotation_receipt%ROWTYPE;
  next_generation bigint;
BEGIN
  IF p_request IS NULL OR p_device IS NULL OR p_driver IS NULL OR p_actor IS NULL
     OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN 'DENIED'; END IF;
  -- Shared device-first lock with lifecycle changes; then approval and authority.
  SELECT * INTO dev FROM public.devices WHERE id=p_device FOR UPDATE;
  IF NOT FOUND OR dev.status_enum_217<>'OPERATIVO' OR dev.driver_id_text_217 IS DISTINCT FROM p_driver
  THEN RETURN 'DENIED'; END IF;
  SELECT * INTO approval FROM public.fixture_rotation_approval WHERE request_id=p_request FOR UPDATE;
  IF NOT FOUND OR approval.device_row_id IS DISTINCT FROM p_device
     OR approval.driver_id IS DISTINCT FROM p_driver OR approval.actor_id IS DISTINCT FROM p_actor
     OR approval.request_hash IS DISTINCT FROM p_hash THEN RETURN 'DENIED'; END IF;
  SELECT * INTO authority FROM public.device_credential_authority WHERE device_row_id=p_device FOR UPDATE;
  IF NOT FOUND THEN RETURN 'DENIED'; END IF;
  SELECT * INTO saved FROM public.fixture_rotation_receipt WHERE request_id=p_request;
  IF FOUND THEN
    IF saved.device_row_id=p_device AND saved.driver_id=p_driver AND saved.actor_id=p_actor
       AND saved.request_hash=p_hash AND saved.generation=authority.generation
       AND authority.driver_id=p_driver AND authority.revoked_at IS NULL
    THEN RETURN 'COMMITTED_REPLAY'; END IF;
    RETURN 'DENIED';
  END IF;
  IF approval.expires_at<=clock_timestamp() OR authority.generation<>approval.expected_generation
  THEN RETURN 'DENIED'; END IF;
  UPDATE public.device_credential_authority
  SET driver_id=p_driver,generation=generation+1,revoked_at=NULL,updated_at=clock_timestamp()
  WHERE device_row_id=p_device AND generation=approval.expected_generation
  RETURNING generation INTO next_generation;
  IF NOT FOUND THEN RETURN 'DENIED'; END IF;
  INSERT INTO public.fixture_rotation_receipt(request_id,device_row_id,driver_id,actor_id,request_hash,generation)
  VALUES(p_request,p_device,p_driver,p_actor,p_hash,next_generation);
  RETURN 'COMMITTED_NEW';
END
$rotation$;
REVOKE ALL ON FUNCTION public.fixture_rotate_authority(uuid,uuid,text,text,text),
  public.fixture_reject_receipt_mutation() FROM PUBLIC, anon, authenticated, fixture_device_writer, fixture_fence_executor;

-- Previous fixture finishes at generation 16, revoked, owner A.
INSERT INTO public.fixture_rotation_approval VALUES
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','fixture-driver-a','fixture-actor',repeat('a',64),16,clock_timestamp()+interval '10 minutes'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','fixture-driver-a','fixture-actor',repeat('b',64),16,clock_timestamp()+interval '10 minutes'),
 ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','fixture-driver-a','fixture-actor',repeat('c',64),16,clock_timestamp()-interval '1 second'),
 ('10000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','fixture-driver-a','fixture-actor',repeat('d',64),17,clock_timestamp()+interval '10 minutes');
DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
DECLARE r constant uuid := '10000000-0000-4000-8000-000000000001';
BEGIN
  IF public.fixture_rotate_authority(r,d,'fixture-driver-a','other-actor',repeat('a',64))<>'DENIED'
     OR public.fixture_rotate_authority(r,d,'fixture-driver-a','fixture-actor',repeat('b',64))<>'DENIED'
     OR public.fixture_rotate_authority(r,d,'fixture-driver-b','fixture-actor',repeat('a',64))<>'DENIED'
     OR public.fixture_rotate_authority('10000000-0000-4000-8000-000000000003',d,'fixture-driver-a','fixture-actor',repeat('c',64))<>'DENIED'
  THEN RAISE EXCEPTION 'Unauthorized or expired approval accepted'; END IF;
  IF public.fixture_rotate_authority(r,d,'fixture-driver-a','fixture-actor',repeat('a',64))<>'COMMITTED_NEW'
  THEN RAISE EXCEPTION 'Initial rotation failed'; END IF;
  IF public.fixture_rotate_authority(r,d,'fixture-driver-a','fixture-actor',repeat('a',64))<>'COMMITTED_REPLAY'
     OR public.fixture_rotate_authority('10000000-0000-4000-8000-000000000002',d,'fixture-driver-a','fixture-actor',repeat('b',64))<>'DENIED'
     OR (SELECT count(*) FROM public.fixture_rotation_receipt)<>1
     OR NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',17)
  THEN RAISE EXCEPTION 'Receipt replay or stale CAS failed'; END IF;
  BEGIN
    UPDATE public.fixture_rotation_receipt SET generation=1 WHERE request_id=r;
    RAISE EXCEPTION 'Receipt mutation allowed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM public.fixture_rotation_receipt WHERE request_id=r;
    RAISE EXCEPTION 'Receipt deletion allowed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    TRUNCATE public.fixture_rotation_receipt;
    RAISE EXCEPTION 'Receipt truncate allowed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END
$test$;
BEGIN;
DO $test$
BEGIN
  IF public.fixture_rotate_authority('10000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','fixture-driver-a','fixture-actor',repeat('d',64))<>'COMMITTED_NEW'
  THEN RAISE EXCEPTION 'Rollback setup failed'; END IF;
END
$test$;
ROLLBACK;
DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF (SELECT count(*) FROM public.fixture_rotation_receipt)<>1
     OR NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',17)
  THEN RAISE EXCEPTION 'Partial rotation rollback'; END IF;
END
$test$;
-- Actual concurrent execution follows in CI: two sessions use approval 004.
\echo TAD_DEVICE_ROTATION_RECEIPT_BASE_PASS
