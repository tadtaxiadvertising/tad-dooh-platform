-- Disposable PostgreSQL fixture only. Never execute against production.
DO $guard$
BEGIN
  IF current_database() <> 'tad_device_credential_fixture'
     OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Refusing non-fixture database';
  END IF;
END
$guard$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE TABLE public.drivers (id text PRIMARY KEY);
CREATE TABLE public.devices (
  id uuid PRIMARY KEY,
  device_id text NOT NULL UNIQUE,
  driver_id_text_217 text REFERENCES public.drivers(id),
  status_enum_217 text NOT NULL
);
INSERT INTO public.drivers VALUES ('fixture-driver-a'), ('fixture-driver-b');
INSERT INTO public.devices VALUES
  ('00000000-0000-4000-8000-000000000001','fixture-hardware','fixture-driver-a','OPERATIVO');

\ir device-credential-authority.sql

-- Test-only predicate: authenticated JWT and expiry checks are prerequisites.
-- UUID identifies the immutable device row; hardware ID alone is not authority.
CREATE FUNCTION pg_temp.matches_authority(hardware text, subject uuid, owner text, epoch bigint)
RETURNS boolean LANGUAGE sql STABLE AS $test$
  SELECT EXISTS (
    SELECT 1 FROM public.device_credential_authority a
    JOIN public.devices d ON d.id=a.device_row_id
    WHERE d.id=subject AND d.device_id=hardware
      AND d.status_enum_217='OPERATIVO'
      AND d.driver_id_text_217=a.driver_id AND a.driver_id=owner
      AND a.generation=epoch AND a.revoked_at IS NULL
  )
$test$;

DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1) THEN
    RAISE EXCEPTION 'Unclassified device authorized';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('anon'),('authenticated')) AS roles(name)
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) AS privileges(name)
    WHERE has_table_privilege(roles.name,'public.device_credential_authority',privileges.name)
  ) THEN RAISE EXCEPTION 'Client grant present'; END IF;
END
$test$;

-- Only synthetic authorized enrollment. No real enrollment endpoint.
INSERT INTO public.device_credential_authority(device_row_id,driver_id,generation)
VALUES ('00000000-0000-4000-8000-000000000001','fixture-driver-a',1);
DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-b',1)
     OR pg_temp.matches_authority('other-hardware',d,'fixture-driver-a',1)
     OR pg_temp.matches_authority('fixture-hardware','00000000-0000-4000-8000-000000000002','fixture-driver-a',1)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',2)
  THEN RAISE EXCEPTION 'Authority binding mismatch'; END IF;
END
$test$;

BEGIN;
DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
DECLARE affected integer;
BEGIN
  -- Example CAS under row lock. All lifecycle writers must share lock order.
  PERFORM 1 FROM public.devices WHERE id=d FOR UPDATE;
  UPDATE public.device_credential_authority
  SET generation=generation+1, revoked_at=clock_timestamp(), updated_at=clock_timestamp()
  WHERE device_row_id=d AND generation=1 AND revoked_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected<>1 OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',2)
  THEN RAISE EXCEPTION 'Revocation failed'; END IF;
  UPDATE public.device_credential_authority
  SET generation=generation+1, revoked_at=clock_timestamp()
  WHERE device_row_id=d AND generation=1 AND revoked_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected<>0 THEN RAISE EXCEPTION 'Stale retry mutated authority'; END IF;
END
$test$;
ROLLBACK;

DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
BEGIN
  IF NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1)
  THEN RAISE EXCEPTION 'Rollback failed to restore generation'; END IF;
END
$test$;

BEGIN;
DO $test$
DECLARE d constant uuid := '00000000-0000-4000-8000-000000000001';
DECLARE affected integer;
BEGIN
  PERFORM 1 FROM public.devices WHERE id=d FOR UPDATE;
  UPDATE public.devices SET status_enum_217='SUSPENDIDO' WHERE id=d;
  UPDATE public.device_credential_authority
  SET generation=generation+1, revoked_at=clock_timestamp(), updated_at=clock_timestamp()
  WHERE device_row_id=d AND generation=1 AND revoked_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION 'Suspension transition failed'; END IF;
  -- Reactivation alone must not restore old authority.
  UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=d;
  IF pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',2)
  THEN RAISE EXCEPTION 'Reactivation resurrected credential'; END IF;

  -- Synthetic authorized re-pairing, preserving generation across owner changes.
  UPDATE public.devices SET driver_id_text_217='fixture-driver-b' WHERE id=d;
  UPDATE public.device_credential_authority
  SET driver_id='fixture-driver-b', generation=generation+1, revoked_at=NULL, updated_at=clock_timestamp()
  WHERE device_row_id=d AND generation=2 AND revoked_at IS NOT NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected<>1 OR NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-b',3)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1)
  THEN RAISE EXCEPTION 'Re-pair failed'; END IF;

  -- A→B→A must never resurrect A's original generation.
  UPDATE public.devices SET driver_id_text_217='fixture-driver-a' WHERE id=d;
  UPDATE public.device_credential_authority
  SET driver_id='fixture-driver-a', generation=generation+1, updated_at=clock_timestamp()
  WHERE device_row_id=d AND generation=3;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected<>1 OR NOT pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',4)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-a',1)
     OR pg_temp.matches_authority('fixture-hardware',d,'fixture-driver-b',3)
  THEN RAISE EXCEPTION 'ABA owner change resurrected credential'; END IF;

  -- No cascading deletion of authority/history.
  BEGIN
    DELETE FROM public.devices WHERE id=d;
    RAISE EXCEPTION 'Device deletion unexpectedly succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END
$test$;
COMMIT;

\echo TAD_DEVICE_CREDENTIAL_AUTHORITY_CANDIDATE_PASS
