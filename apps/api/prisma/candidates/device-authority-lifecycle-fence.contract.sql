-- Run the original contract in the same isolated session before the extension.
\ir device-credential-authority.contract.sql
\ir device-authority-lifecycle-fence.sql
ALTER TABLE public.devices ADD COLUMN is_online boolean NOT NULL DEFAULT true;

-- Prior contract finishes with generation 4 and owner A.
DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  UPDATE public.devices SET is_online=false WHERE id=d;
  UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=d;
  IF NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',4)
  THEN RAISE EXCEPTION 'Connectivity/no-op revoked authority'; END IF;

  UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=d;
  UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=d;
  IF NOT EXISTS (SELECT 1 FROM public.device_credential_authority
    WHERE device_row_id=d AND generation=6 AND revoked_at IS NOT NULL)
    OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',4)
  THEN RAISE EXCEPTION 'Status ABA restored authority'; END IF;

  -- No enrollment implied by device changes. Explicit fixture-only rotation.
  UPDATE public.device_credential_authority
  SET generation=7, revoked_at=NULL WHERE device_row_id=d;
  IF NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',7)
  THEN RAISE EXCEPTION 'Synthetic rotation failed'; END IF;

  UPDATE public.devices SET driver_id_text_217='fixture-driver-b' WHERE id=d;
  UPDATE public.devices SET driver_id_text_217='fixture-driver-a' WHERE id=d;
  UPDATE public.devices SET device_id='renamed-hardware' WHERE id=d;
  UPDATE public.devices SET device_id='fixture-hardware' WHERE id=d;
  IF NOT EXISTS (SELECT 1 FROM public.device_credential_authority
    WHERE device_row_id=d AND generation=11 AND revoked_at IS NOT NULL)
    OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',7)
  THEN RAISE EXCEPTION 'Owner/hardware ABA restored authority'; END IF;

  BEGIN
    UPDATE public.device_credential_authority SET generation=1 WHERE device_row_id=d;
    RAISE EXCEPTION 'Generation reset accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.device_credential_authority SET revoked_at=NULL WHERE device_row_id=d;
    RAISE EXCEPTION 'Revocation cleared without rotation';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM public.device_credential_authority WHERE device_row_id=d;
    RAISE EXCEPTION 'Authority deletion accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    TRUNCATE public.device_credential_authority;
    RAISE EXCEPTION 'Authority truncate accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Failure after a device mutation must also undo the fence.
  BEGIN
    UPDATE public.devices SET driver_id_text_217=NULL WHERE id=d;
    RAISE EXCEPTION 'fixture rollback' USING ERRCODE='P0002';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.devices WHERE id=d AND driver_id_text_217='fixture-driver-a')
     OR NOT EXISTS (SELECT 1 FROM public.device_credential_authority WHERE device_row_id=d AND generation=11)
  THEN RAISE EXCEPTION 'Partial lifecycle rollback'; END IF;
END
$test$;

INSERT INTO public.devices VALUES
 ('00000000-0000-4000-8000-000000000002','unclassified','fixture-driver-a','OPERATIVO',true);
UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='unclassified';
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.device_credential_authority)<>1
  THEN RAISE EXCEPTION 'Automatic enrollment'; END IF;
END
$test$;

-- Restricted writer: ordinary telemetry remains permitted. A lifecycle change
-- cannot silently skip authority rows hidden by RLS. No production grants.
CREATE ROLE fixture_device_writer NOLOGIN;
GRANT USAGE ON SCHEMA public TO fixture_device_writer;
GRANT SELECT, UPDATE ON public.devices TO fixture_device_writer;
GRANT SELECT, UPDATE ON public.device_credential_authority TO fixture_device_writer;
SET ROLE fixture_device_writer;
UPDATE public.devices SET is_online=true WHERE device_id='fixture-hardware';
DO $test$
BEGIN
  BEGIN
    UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-hardware';
    RAISE EXCEPTION 'Restricted writer bypassed fence';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$test$;
RESET ROLE;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.devices
    WHERE device_id='fixture-hardware' AND status_enum_217='OPERATIVO' AND is_online)
    OR NOT EXISTS (SELECT 1 FROM public.device_credential_authority
    WHERE generation=11 AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Restricted transition did not roll back'; END IF;
END
$test$;
\echo TAD_DEVICE_AUTHORITY_LIFECYCLE_FENCE_PASS
