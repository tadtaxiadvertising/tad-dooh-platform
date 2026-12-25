-- Disposable extension: run AFTER the rotation concurrency fixture.
-- Real registry candidate DDL, reduced administrative profile table.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE ROLE service_role NOLOGIN;
\ir auth-subject-registry.sql
CREATE TABLE public.users (id uuid PRIMARY KEY, role text NOT NULL);
INSERT INTO public.users VALUES
 ('20000000-0000-4000-8000-000000000001','ADMIN'),
 ('20000000-0000-4000-8000-000000000002','ADMIN'),
 ('20000000-0000-4000-8000-000000000003','ADMIN');
INSERT INTO public.auth_subject_registry(auth_subject,origin,entity_id,state) VALUES
 ('30000000-0000-4000-8000-000000000001','ADMIN','20000000-0000-4000-8000-000000000001','BOUND'),
 ('30000000-0000-4000-8000-000000000002','ADMIN','20000000-0000-4000-8000-000000000002','BOUND'),
 ('30000000-0000-4000-8000-000000000003','ADMIN','20000000-0000-4000-8000-000000000003','BOUND');
-- The previous contract ends with generation 20, revoked, owner A.
INSERT INTO public.fixture_rotation_approval VALUES
 ('40000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','fixture-driver-a','30000000-0000-4000-8000-000000000001',repeat('a',64),20,clock_timestamp()+interval '10 minutes'),
 ('40000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','fixture-driver-a','30000000-0000-4000-8000-000000000002',repeat('b',64),20,clock_timestamp()+interval '10 minutes'),
 ('40000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','fixture-driver-a','30000000-0000-4000-8000-000000000003',repeat('c',64),20,clock_timestamp()+interval '10 minutes');

-- Test-only wrapper. p_subject and p_entity represent an already verified
-- server actor, not client-provided identities. No public or runtime grants.
CREATE FUNCTION public.fixture_rotate_classified_admin(
  p_subject uuid,p_entity uuid,p_request uuid,p_device uuid,p_driver text,p_hash text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $rotation$
DECLARE
  classification public.auth_subject_registry%ROWTYPE;
  profile_role text;
BEGIN
  IF p_subject IS NULL OR p_entity IS NULL THEN RETURN 'DENIED'; END IF;
  -- FOR SHARE conflicts with non-key UPDATE and DELETE. Lock by immutable key
  -- before evaluating the current row. Hold both locks through rotation commit.
  SELECT * INTO classification FROM public.auth_subject_registry
  WHERE auth_subject=p_subject FOR SHARE;
  IF NOT FOUND OR classification.origin<>'ADMIN' OR classification.state<>'BOUND'
     OR classification.entity_id IS DISTINCT FROM p_entity::text
  THEN RETURN 'DENIED'; END IF;
  SELECT role INTO profile_role FROM public.users WHERE id=p_entity FOR SHARE;
  IF NOT FOUND OR profile_role IS DISTINCT FROM 'ADMIN' THEN RETURN 'DENIED'; END IF;
  RETURN public.fixture_rotate_authority(p_request,p_device,p_driver,p_subject::text,p_hash);
END
$rotation$;
REVOKE ALL ON FUNCTION public.fixture_rotate_classified_admin(uuid,uuid,uuid,uuid,text,text)
FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;

DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
DECLARE a constant uuid := '30000000-0000-4000-8000-000000000001';
DECLARE b constant uuid := '20000000-0000-4000-8000-000000000002';
BEGIN
  IF public.fixture_rotate_classified_admin(a,b,'40000000-0000-4000-8000-000000000001',d,'fixture-driver-a',repeat('a',64))<>'DENIED'
     OR public.fixture_rotate_classified_admin('30000000-0000-4000-8000-000000000099',b,'40000000-0000-4000-8000-000000000001',d,'fixture-driver-a',repeat('a',64))<>'DENIED'
  THEN RAISE EXCEPTION 'Unknown or mismatched classification accepted'; END IF;
  UPDATE public.users SET role='DRIVER' WHERE id='20000000-0000-4000-8000-000000000003';
  IF public.fixture_rotate_classified_admin('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003','40000000-0000-4000-8000-000000000003',d,'fixture-driver-a',repeat('c',64))<>'DENIED'
  THEN RAISE EXCEPTION 'Demoted administrator accepted'; END IF;
  IF (SELECT count(*) FROM public.fixture_rotation_receipt)<>2
     OR NOT EXISTS(SELECT 1 FROM public.device_credential_authority WHERE generation=20 AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Denied operations mutated authority'; END IF;
END
$test$;
\echo TAD_DEVICE_ADMIN_FENCE_BASE_PASS
