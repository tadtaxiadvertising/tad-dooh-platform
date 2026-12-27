-- Disposable alternative receiver contract, not production DDL.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE VIEW public.fixture_playback_signed_current_key
WITH (security_invoker=true,security_barrier=true) AS
SELECT b.device_row_id,b.driver_id,b.generation,b.key_fingerprint
FROM public.fixture_playback_current_key b
JOIN public.fixture_playback_key_reservation k
  ON k.key_fingerprint=b.key_fingerprint AND k.device_row_id=b.device_row_id
WHERE b.source='FIRST_KEY' OR (
 b.source='ROTATION' AND EXISTS(
  SELECT 1 FROM public.fixture_rotation_receipt r
  JOIN public.fixture_possession_challenge c ON c.request_id=r.request_id
  JOIN public.fixture_rotation_challenge_material m ON m.challenge_id=c.challenge_id
  WHERE r.device_row_id=b.device_row_id AND r.generation=b.generation
    AND c.key_fingerprint=b.key_fingerprint AND c.consumed_at IS NOT NULL
 )
);
REVOKE ALL ON public.fixture_playback_signed_current_key
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
