-- Synthetic role boundary experiment, not an approved migration.
-- Requires the isolated lifecycle fixture. Compare against invoker fail-closed baseline.
\ir device-authority-lifecycle-fence.contract.sql

-- A dedicated owner for exactly one revocation-only trigger function.
-- Neither a login, table owner, member of the application role, nor BYPASSRLS.
CREATE ROLE fixture_fence_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO fixture_fence_executor;
GRANT SELECT (device_row_id, generation, revoked_at, updated_at),
      UPDATE (generation, revoked_at, updated_at)
ON public.device_credential_authority TO fixture_fence_executor;
ALTER TABLE public.device_credential_authority FORCE ROW LEVEL SECURITY;
CREATE POLICY fixture_fence_read ON public.device_credential_authority
  FOR SELECT TO fixture_fence_executor USING (true);
CREATE POLICY fixture_fence_revoke ON public.device_credential_authority
  FOR UPDATE TO fixture_fence_executor USING (true)
  WITH CHECK (revoked_at IS NOT NULL);

-- Replace only the existing trigger implementation in this fixture.
-- No dynamic SQL, parameters from clients, credential issuance or external calls.
CREATE OR REPLACE FUNCTION public.fence_device_authority_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
SET row_security = on AS $fence$
BEGIN
  IF TG_RELID <> 'public.devices'::regclass OR TG_OP <> 'UPDATE'
     OR TG_WHEN <> 'AFTER' OR TG_LEVEL <> 'ROW' THEN
    RAISE EXCEPTION 'Invalid revocation context';
  END IF;
  UPDATE public.device_credential_authority
  SET generation = generation + 1,
      revoked_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE device_row_id = OLD.id;
  RETURN NEW;
END
$fence$;
ALTER FUNCTION public.fence_device_authority_change() OWNER TO fixture_fence_executor;
REVOKE ALL ON FUNCTION public.fence_device_authority_change()
  FROM PUBLIC, anon, authenticated, fixture_device_writer;

-- Remove the deliberately broader grants from the earlier negative fixture.
REVOKE ALL ON public.device_credential_authority FROM fixture_device_writer;
REVOKE UPDATE ON public.devices FROM fixture_device_writer;
GRANT UPDATE (status_enum_217, driver_id_text_217, is_online)
  ON public.devices TO fixture_device_writer;

DO $test$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname='fixture_fence_executor'
    AND (rolcanlogin OR rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit)
  ) OR pg_has_role('fixture_device_writer','fixture_fence_executor','MEMBER')
    OR has_schema_privilege('fixture_fence_executor','public','CREATE')
    OR has_function_privilege('fixture_device_writer','public.fence_device_authority_change()','EXECUTE')
    OR has_function_privilege('anon','public.fence_device_authority_change()','EXECUTE')
    OR has_function_privilege('authenticated','public.fence_device_authority_change()','EXECUTE')
    OR has_any_column_privilege('fixture_device_writer','public.device_credential_authority','UPDATE')
    OR has_any_column_privilege('fixture_device_writer','public.device_credential_authority','SELECT')
    OR has_column_privilege('fixture_fence_executor','public.device_credential_authority','driver_id','UPDATE')
    OR has_table_privilege('fixture_fence_executor','public.device_credential_authority','DELETE')
    OR has_table_privilege('fixture_fence_executor','public.device_credential_authority','TRUNCATE')
    OR has_table_privilege('fixture_fence_executor','public.device_credential_authority','INSERT')
  THEN RAISE EXCEPTION 'Unexpected authority privilege'; END IF;
END
$test$;

-- Prior fixture ends generation 11, revoked. Explicit synthetic rotation.
UPDATE public.device_credential_authority SET generation=12, revoked_at=NULL;
SET ROLE fixture_device_writer;
UPDATE public.devices SET is_online=false WHERE device_id='fixture-hardware';
UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='fixture-hardware';
RESET ROLE;
DO $test$
BEGIN
  IF NOT pg_temp.matches_authority('fixture-hardware','00000000-0000-4000-8000-000000000001','fixture-driver-a',12)
  THEN RAISE EXCEPTION 'Telemetry or no-op changed authorization'; END IF;
END
$test$;

SET ROLE fixture_device_writer;
UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-hardware';
UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='fixture-hardware';
DO $test$
BEGIN
  BEGIN
    UPDATE public.device_credential_authority SET revoked_at=NULL, generation=generation+1;
    RAISE EXCEPTION 'Device writer obtained direct authority access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$test$;
RESET ROLE;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.device_credential_authority WHERE generation=14 AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Restricted writer failed to revoke status ABA'; END IF;
END
$test$;

-- Even the executor role cannot clear revocation through its RLS policy.
SET ROLE fixture_fence_executor;
DO $test$
BEGIN
  BEGIN
    UPDATE public.device_credential_authority SET generation=generation+1, revoked_at=NULL;
    RAISE EXCEPTION 'Executor cleared revocation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$test$;
RESET ROLE;

-- Owner changes also revoke; the executor cannot change ownership itself.
SET ROLE fixture_device_writer;
UPDATE public.devices SET driver_id_text_217='fixture-driver-b' WHERE device_id='fixture-hardware';
UPDATE public.devices SET driver_id_text_217='fixture-driver-a' WHERE device_id='fixture-hardware';
RESET ROLE;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.device_credential_authority WHERE generation=16 AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Owner ABA did not advance authority'; END IF;
END
$test$;

-- Simulate permission drift: lifecycle mutation must roll back, not succeed.
REVOKE UPDATE (generation) ON public.device_credential_authority FROM fixture_fence_executor;
SET ROLE fixture_device_writer;
DO $test$
BEGIN
  BEGIN
    UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-hardware';
    RAISE EXCEPTION 'Lifecycle change survived missing fence permission';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END
$test$;
RESET ROLE;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.devices WHERE device_id='fixture-hardware' AND status_enum_217='OPERATIVO')
     OR NOT EXISTS (SELECT 1 FROM public.device_credential_authority WHERE generation=16 AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Permission drift caused partial commit'; END IF;
END
$test$;
\echo TAD_DEVICE_AUTHORITY_LEAST_PRIVILEGE_FIXTURE_PASS
