-- Disposable fixture only. Never use this synthetic history for production backfill.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
BEGIN;
CREATE TABLE public.fixture_playback_key_reservation (
  key_fingerprint text PRIMARY KEY CHECK (key_fingerprint ~ '^[0-9a-f]{64}$'),
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE public.fixture_playback_key_reservation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_playback_key_reservation
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
-- Only existing synthetic committed history. Ambiguity aborts the whole
-- setup instead of selecting a winner or silently ignoring any association.
INSERT INTO public.fixture_playback_key_reservation(key_fingerprint,device_row_id)
SELECT DISTINCT key_fingerprint,device_row_id FROM public.fixture_playback_verified_key_history;

CREATE TRIGGER fixture_key_reservation_immutable BEFORE UPDATE OR DELETE ON public.fixture_playback_key_reservation
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_key_reservation_no_truncate BEFORE TRUNCATE ON public.fixture_playback_key_reservation
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

CREATE FUNCTION public.fixture_reserve_playback_key(p_fingerprint text,p_device uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $reserve$
DECLARE existing uuid;
BEGIN
  -- Unique index is the serialization point across different device locks.
  -- A second statement sees the committed winner at READ COMMITTED.
  INSERT INTO public.fixture_playback_key_reservation(key_fingerprint,device_row_id)
  VALUES(p_fingerprint,p_device) ON CONFLICT(key_fingerprint) DO NOTHING;
  SELECT device_row_id INTO existing FROM public.fixture_playback_key_reservation
  WHERE key_fingerprint=p_fingerprint;
  IF NOT FOUND OR existing IS DISTINCT FROM p_device THEN
    RAISE EXCEPTION 'PLAYBACK_KEY_ALREADY_RESERVED' USING ERRCODE='23505';
  END IF;
END
$reserve$;
CREATE FUNCTION public.fixture_reserve_first_receipt_key()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $reserve$
BEGIN
  PERFORM public.fixture_reserve_playback_key(NEW.key_fingerprint,NEW.device_row_id);
  RETURN NEW;
END
$reserve$;
CREATE TRIGGER fixture_reserve_first_receipt_key BEFORE INSERT ON public.fixture_first_key_receipt
FOR EACH ROW EXECUTE FUNCTION public.fixture_reserve_first_receipt_key();

CREATE FUNCTION public.fixture_reserve_consumed_rotation_key()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $reserve$
DECLARE owner_id uuid;
BEGIN
  SELECT h.device_row_id INTO STRICT owner_id
  FROM public.fixture_playback_verified_key_history h
  JOIN public.fixture_rotation_receipt r
    ON r.device_row_id=h.device_row_id AND r.generation=h.generation
  WHERE r.request_id=NEW.request_id AND h.source='ROTATION'
    AND h.key_fingerprint=NEW.key_fingerprint;
  PERFORM public.fixture_reserve_playback_key(NEW.key_fingerprint,owner_id);
  RETURN NEW;
END
$reserve$;
CREATE TRIGGER fixture_reserve_consumed_rotation_key AFTER UPDATE ON public.fixture_possession_challenge
FOR EACH ROW WHEN (OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL)
EXECUTE FUNCTION public.fixture_reserve_consumed_rotation_key();
REVOKE ALL ON FUNCTION public.fixture_reserve_playback_key(text,uuid),
 public.fixture_reserve_first_receipt_key(),public.fixture_reserve_consumed_rotation_key()
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
COMMIT;
