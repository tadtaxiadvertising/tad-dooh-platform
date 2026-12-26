-- Disposable fixture: first-key trust must originate in an independently
-- reviewed operator ceremony, never public registration or first contact.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE TABLE public.fixture_first_key_approval (
  approval_id uuid PRIMARY KEY,
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  driver_id text NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  auth_subject uuid NOT NULL REFERENCES public.auth_subject_registry(auth_subject) ON DELETE RESTRICT,
  key_fingerprint text NOT NULL CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
  transcript_hash text NOT NULL UNIQUE CHECK (transcript_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  invalidated_at timestamptz
);
CREATE TABLE public.fixture_first_key_receipt (
  approval_id uuid PRIMARY KEY REFERENCES public.fixture_first_key_approval(approval_id) ON DELETE RESTRICT,
  device_row_id uuid NOT NULL UNIQUE REFERENCES public.device_credential_authority(device_row_id) ON DELETE RESTRICT,
  key_fingerprint text NOT NULL UNIQUE CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
  generation bigint NOT NULL CHECK (generation=1),
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.fixture_first_key_approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fixture_first_key_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_first_key_approval, public.fixture_first_key_receipt FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;

CREATE FUNCTION public.fixture_first_key_preserve()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
BEGIN
  IF TG_OP<>'UPDATE' THEN
    RAISE EXCEPTION 'Approval history cannot be removed' USING ERRCODE='23514';
  END IF;
  IF OLD.invalidated_at IS NOT NULL OR NEW.invalidated_at IS NULL
     OR NEW.approval_id IS DISTINCT FROM OLD.approval_id
     OR NEW.device_row_id IS DISTINCT FROM OLD.device_row_id
     OR NEW.driver_id IS DISTINCT FROM OLD.driver_id
     OR NEW.auth_subject IS DISTINCT FROM OLD.auth_subject
     OR NEW.key_fingerprint IS DISTINCT FROM OLD.key_fingerprint
     OR NEW.transcript_hash IS DISTINCT FROM OLD.transcript_hash
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
  THEN RAISE EXCEPTION 'Invalid first-key approval transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER fixture_first_key_preserve BEFORE UPDATE OR DELETE ON public.fixture_first_key_approval
FOR EACH ROW EXECUTE FUNCTION public.fixture_first_key_preserve();
CREATE TRIGGER fixture_first_key_no_truncate BEFORE TRUNCATE ON public.fixture_first_key_approval
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_first_key_preserve();
CREATE TRIGGER fixture_first_key_receipt_immutable BEFORE UPDATE OR DELETE ON public.fixture_first_key_receipt
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_first_key_receipt_no_truncate BEFORE TRUNCATE ON public.fixture_first_key_receipt
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

-- A device with no authority row still needs a lifecycle fence. The invoker
-- experiment deliberately fails on missing permissions instead of skipping RLS.
CREATE FUNCTION public.fixture_invalidate_first_key_approval()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $fence$
BEGIN
  UPDATE public.fixture_first_key_approval SET invalidated_at=clock_timestamp()
  WHERE device_row_id=OLD.id AND invalidated_at IS NULL;
  RETURN NEW;
END
$fence$;
CREATE TRIGGER fixture_first_key_lifecycle AFTER UPDATE ON public.devices
FOR EACH ROW WHEN (
  OLD.device_id IS DISTINCT FROM NEW.device_id OR
  OLD.driver_id_text_217 IS DISTINCT FROM NEW.driver_id_text_217 OR
  OLD.status_enum_217 IS DISTINCT FROM NEW.status_enum_217
) EXECUTE FUNCTION public.fixture_invalidate_first_key_approval();

-- Trusted verifier outputs, NOT raw client fields or signature validation.
-- The fixture administrator is independently classified before mutation.
CREATE FUNCTION public.fixture_enroll_first_key(
  p_approval uuid,p_subject uuid,p_entity uuid,p_device uuid,p_driver text,
  p_fingerprint text,p_transcript text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $enroll$
DECLARE
  registry public.auth_subject_registry%ROWTYPE;
  dev public.devices%ROWTYPE;
  approval public.fixture_first_key_approval%ROWTYPE;
  saved public.fixture_first_key_receipt%ROWTYPE;
  authority public.device_credential_authority%ROWTYPE;
  profile_role text;
BEGIN
  SELECT * INTO registry FROM public.auth_subject_registry WHERE auth_subject=p_subject FOR SHARE;
  IF NOT FOUND OR registry.origin<>'ADMIN' OR registry.state<>'BOUND'
     OR registry.entity_id IS DISTINCT FROM p_entity::text THEN RETURN 'DENIED'; END IF;
  SELECT role INTO profile_role FROM public.users WHERE id=p_entity FOR SHARE;
  IF NOT FOUND OR profile_role IS DISTINCT FROM 'ADMIN' THEN RETURN 'DENIED'; END IF;
  SELECT * INTO dev FROM public.devices WHERE id=p_device FOR UPDATE;
  IF NOT FOUND OR dev.status_enum_217<>'OPERATIVO' OR dev.driver_id_text_217 IS DISTINCT FROM p_driver
  THEN RETURN 'DENIED'; END IF;
  SELECT * INTO approval FROM public.fixture_first_key_approval WHERE approval_id=p_approval FOR UPDATE;
  IF NOT FOUND OR approval.device_row_id IS DISTINCT FROM p_device
     OR approval.driver_id IS DISTINCT FROM p_driver OR approval.auth_subject IS DISTINCT FROM p_subject
     OR approval.key_fingerprint IS DISTINCT FROM p_fingerprint OR approval.transcript_hash IS DISTINCT FROM p_transcript
     OR approval.invalidated_at IS NOT NULL OR approval.expires_at<=clock_timestamp()
  THEN RETURN 'DENIED'; END IF;
  SELECT * INTO saved FROM public.fixture_first_key_receipt WHERE approval_id=p_approval;
  IF FOUND THEN
    SELECT * INTO authority FROM public.device_credential_authority WHERE device_row_id=p_device FOR UPDATE;
    IF FOUND AND authority.generation=1 AND authority.revoked_at IS NULL
       AND authority.driver_id=p_driver AND saved.device_row_id=p_device AND saved.key_fingerprint=p_fingerprint
    THEN RETURN 'COMMITTED_REPLAY'; END IF;
    RETURN 'DENIED';
  END IF;
  IF EXISTS(SELECT 1 FROM public.device_credential_authority WHERE device_row_id=p_device)
     OR EXISTS(SELECT 1 FROM public.fixture_first_key_receipt WHERE key_fingerprint=p_fingerprint)
  THEN RETURN 'DENIED'; END IF;
  -- If any invariant conflicts, both inserts roll back. No upsert or reset.
  INSERT INTO public.device_credential_authority(device_row_id,driver_id,generation)
  VALUES(p_device,p_driver,1);
  INSERT INTO public.fixture_first_key_receipt(approval_id,device_row_id,key_fingerprint,generation)
  VALUES(p_approval,p_device,p_fingerprint,1);
  IF approval.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'Approval expired during first enrollment' USING ERRCODE='23514';
  END IF;
  RETURN 'COMMITTED_NEW';
END
$enroll$;
REVOKE ALL ON FUNCTION public.fixture_enroll_first_key(uuid,uuid,uuid,uuid,text,text,text),
  public.fixture_first_key_preserve(),public.fixture_invalidate_first_key_approval()
FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;

INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online) VALUES
 ('00000000-0000-4000-8000-000000000003','first-key-race','fixture-driver-a','OPERATIVO',false),
 ('00000000-0000-4000-8000-000000000004','first-key-aba','fixture-driver-a','OPERATIVO',false),
 ('00000000-0000-4000-8000-000000000005','first-key-other','fixture-driver-a','OPERATIVO',false);
-- Synthetic operator-approved fingerprints. Production approval creation must
-- lock the same device, validate physical trust and not be publicly callable.
INSERT INTO public.fixture_first_key_approval VALUES
 ('60000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','fixture-driver-a','30000000-0000-4000-8000-000000000004',repeat('a',64),repeat('1',64),clock_timestamp()+interval '5 minutes',NULL),
 ('60000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003','fixture-driver-a','30000000-0000-4000-8000-000000000004',repeat('b',64),repeat('2',64),clock_timestamp()+interval '5 minutes',NULL),
 ('60000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004','fixture-driver-a','30000000-0000-4000-8000-000000000004',repeat('c',64),repeat('3',64),clock_timestamp()+interval '5 minutes',NULL),
 ('60000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005','fixture-driver-a','30000000-0000-4000-8000-000000000004',repeat('a',64),repeat('4',64),clock_timestamp()+interval '5 minutes',NULL);
UPDATE public.devices SET driver_id_text_217='fixture-driver-b' WHERE device_id='first-key-aba';
UPDATE public.devices SET driver_id_text_217='fixture-driver-a' WHERE device_id='first-key-aba';

-- Only synthetic test helpers; no client access.
CREATE FUNCTION public.fixture_first_key_call(p_approval uuid,p_device uuid,p_fingerprint text,p_transcript text)
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $call$
 SELECT public.fixture_enroll_first_key(p_approval,'30000000-0000-4000-8000-000000000004',
  '20000000-0000-4000-8000-000000000004',p_device,'fixture-driver-a',p_fingerprint,p_transcript)
$call$;
REVOKE ALL ON FUNCTION public.fixture_first_key_call(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;
DO $test$
DECLARE r constant uuid := '60000000-0000-4000-8000-000000000001';
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000003';
BEGIN
  IF public.fixture_first_key_call(r,d,repeat('b',64),repeat('1',64))<>'DENIED'
     OR public.fixture_first_key_call(r,d,repeat('a',64),repeat('9',64))<>'DENIED'
     OR public.fixture_first_key_call('60000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004',repeat('c',64),repeat('3',64))<>'DENIED'
     OR public.fixture_enroll_first_key(r,'30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',d,'fixture-driver-a',repeat('a',64),repeat('1',64))<>'DENIED'
  THEN RAISE EXCEPTION 'Unapproved or stale first key accepted'; END IF;
  IF EXISTS(SELECT 1 FROM public.fixture_first_key_receipt)
     OR EXISTS(SELECT 1 FROM public.device_credential_authority WHERE device_row_id=d)
     OR NOT EXISTS(SELECT 1 FROM public.fixture_first_key_approval WHERE approval_id='60000000-0000-4000-8000-000000000003' AND invalidated_at IS NOT NULL)
  THEN RAISE EXCEPTION 'First-key rejection changed authority or missed ABA'; END IF;
  IF has_function_privilege('authenticated','public.fixture_enroll_first_key(uuid,uuid,uuid,uuid,text,text,text)','EXECUTE')
     OR has_function_privilege('fixture_device_writer','public.fixture_first_key_call(uuid,uuid,text,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Untrusted enrollment execution grant'; END IF;
END
$test$;
BEGIN;
DO $test$
BEGIN
  IF public.fixture_first_key_call('60000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',repeat('a',64),repeat('1',64))<>'COMMITTED_NEW'
  THEN RAISE EXCEPTION 'Rollback setup failed'; END IF;
END
$test$;
ROLLBACK;
DO $test$
BEGIN
  IF EXISTS(SELECT 1 FROM public.fixture_first_key_receipt)
     OR EXISTS(SELECT 1 FROM public.device_credential_authority WHERE device_row_id='00000000-0000-4000-8000-000000000003')
  THEN RAISE EXCEPTION 'Partial enrollment rollback'; END IF;
END
$test$;
\echo TAD_DEVICE_FIRST_KEY_BASE_PASS
