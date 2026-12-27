-- Fixture only: install after the existing lifecycle fence and receipt guard.
-- No production DDL, privileges, recovery approval or actor attestation.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;

CREATE TABLE public.fixture_device_lifecycle_revocation (
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  source_generation bigint NOT NULL CHECK (source_generation>0),
  generation bigint NOT NULL CHECK (generation>source_generation AND generation-source_generation=1),
  authority_driver_id text NOT NULL,
  previous_owner text,
  next_owner text,
  previous_status text NOT NULL,
  next_status text NOT NULL,
  hardware_changed boolean NOT NULL,
  revoked_at timestamptz NOT NULL,
  PRIMARY KEY (device_row_id,generation),
  CHECK (hardware_changed OR previous_owner IS DISTINCT FROM next_owner
         OR previous_status IS DISTINCT FROM next_status)
);
ALTER TABLE public.fixture_device_lifecycle_revocation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_device_lifecycle_revocation
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
CREATE TRIGGER fixture_lifecycle_revocation_immutable
BEFORE UPDATE OR DELETE ON public.fixture_device_lifecycle_revocation
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_lifecycle_revocation_no_truncate
BEFORE TRUNCATE ON public.fixture_device_lifecycle_revocation
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

-- Replace only the disposable fixture's fence body. Capture the exact
-- returned authority generation in the same transaction, not a later read.
-- Invoker, fail closed: restricted writers without insert privileges fail.
-- Do not widen grants or infer an authenticated actor from this trigger.
CREATE OR REPLACE FUNCTION public.fence_device_authority_change()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
SET row_security = off AS $fence$
DECLARE
  changed public.device_credential_authority%ROWTYPE;
BEGIN
  UPDATE public.device_credential_authority
  SET generation = generation + 1,
      revoked_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE device_row_id = OLD.id
  RETURNING * INTO changed;
  IF FOUND THEN
    INSERT INTO public.fixture_device_lifecycle_revocation(
      device_row_id,source_generation,generation,authority_driver_id,
      previous_owner,next_owner,previous_status,next_status,hardware_changed,revoked_at)
    VALUES (changed.device_row_id,changed.generation-1,changed.generation,
      changed.driver_id,OLD.driver_id_text_217,NEW.driver_id_text_217,
      OLD.status_enum_217,NEW.status_enum_217,
      OLD.device_id IS DISTINCT FROM NEW.device_id,changed.revoked_at);
  END IF;
  RETURN NEW;
END
$fence$;
-- CREATE OR REPLACE preserves existing function privileges.
REVOKE ALL ON FUNCTION public.fence_device_authority_change() FROM PUBLIC,anon,authenticated;
