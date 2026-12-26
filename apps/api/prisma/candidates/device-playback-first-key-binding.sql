-- EXPAND candidate only; no automatic backfill or production grant.
-- Generation one only until rotation commits the exact approved key binding.
-- A trusted enrollment writer must insert this in the same transaction as
-- first-key authority and enrollment receipt, never on first request.
CREATE TABLE public.device_playback_first_key_binding (
  device_row_id uuid PRIMARY KEY REFERENCES public.device_credential_authority(device_row_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  driver_id text NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  generation bigint NOT NULL CHECK (generation = 1),
  key_fingerprint text NOT NULL UNIQUE CHECK (key_fingerprint ~ '^[0-9a-f]{64}$')
);
ALTER TABLE public.device_playback_first_key_binding ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_playback_first_key_binding FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.prevent_device_playback_key_binding_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $immutable$
BEGIN
  RAISE EXCEPTION 'First playback key binding is immutable' USING ERRCODE='23514';
END
$immutable$;
REVOKE ALL ON FUNCTION public.prevent_device_playback_key_binding_mutation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER device_playback_key_binding_immutable BEFORE UPDATE OR DELETE ON public.device_playback_first_key_binding
FOR EACH ROW EXECUTE FUNCTION public.prevent_device_playback_key_binding_mutation();
CREATE TRIGGER device_playback_key_binding_no_truncate BEFORE TRUNCATE ON public.device_playback_first_key_binding
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_device_playback_key_binding_mutation();
