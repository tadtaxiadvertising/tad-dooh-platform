-- Candidate only. Apply AFTER device-credential-authority.sql in a disposable
-- rehearsal. Not a production migration. No grants or enrollment.
-- All future issuer/writer permissions and lock ordering require separate review.

CREATE FUNCTION public.guard_device_authority_generation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog AS $guard$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Authority history cannot be deleted or truncated' USING ERRCODE='23514';
  END IF;
  IF NEW.device_row_id IS DISTINCT FROM OLD.device_row_id
     OR NEW.generation <> OLD.generation + 1 THEN
    RAISE EXCEPTION 'Authority transition must advance exactly one generation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$guard$;
CREATE TRIGGER device_authority_generation_guard
BEFORE UPDATE OR DELETE ON public.device_credential_authority
FOR EACH ROW EXECUTE FUNCTION public.guard_device_authority_generation();
CREATE TRIGGER device_authority_truncate_guard
BEFORE TRUNCATE ON public.device_credential_authority
FOR EACH STATEMENT EXECUTE FUNCTION public.guard_device_authority_generation();

CREATE FUNCTION public.fence_device_authority_change()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
SET row_security = off AS $fence$
BEGIN
  -- Invoker only: row_security=off does not bypass RLS. It makes an operation
  -- affected by RLS fail rather than silently skip an existing authority row.
  -- This deliberately blocks incompatible restricted writers in the fixture.
  -- Do not solve that by granting BYPASSRLS to a runtime role.
  UPDATE public.device_credential_authority
  SET generation = generation + 1,
      revoked_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE device_row_id = OLD.id;
  RETURN NEW;
END
$fence$;
-- AFTER UPDATE catches changed values even if a BEFORE trigger produced them.
-- A heartbeat, GPS write or no-op status assignment does not invoke this fence.
CREATE TRIGGER device_authority_lifecycle_fence
AFTER UPDATE ON public.devices
FOR EACH ROW WHEN (
  OLD.device_id IS DISTINCT FROM NEW.device_id OR
  OLD.driver_id_text_217 IS DISTINCT FROM NEW.driver_id_text_217 OR
  OLD.status_enum_217 IS DISTINCT FROM NEW.status_enum_217
)
EXECUTE FUNCTION public.fence_device_authority_change();

REVOKE ALL ON FUNCTION public.guard_device_authority_generation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fence_device_authority_change() FROM PUBLIC, anon, authenticated;
