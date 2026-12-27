-- Fixture only. Derive key history from existing immutable receipts, never
-- from an approval alone or a rotation that bypassed verified possession.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE VIEW public.fixture_playback_verified_key_history
WITH (security_invoker=true, security_barrier=true) AS
SELECT device_row_id,driver_id,generation,key_fingerprint,'FIRST_KEY'::text AS source
FROM public.device_playback_first_key_binding
UNION ALL
SELECT r.device_row_id,r.driver_id,r.generation,c.key_fingerprint,'ROTATION'::text AS source
FROM public.fixture_rotation_receipt r
JOIN public.fixture_rotation_approval a
  ON a.request_id=r.request_id AND a.device_row_id=r.device_row_id
 AND a.driver_id=r.driver_id AND a.actor_id=r.actor_id
 AND a.request_hash=r.request_hash
JOIN public.fixture_possession_challenge c
  ON c.request_id=r.request_id AND c.transcript_hash=a.request_hash
WHERE c.consumed_at IS NOT NULL
  AND r.committed_at<=c.consumed_at
  AND c.consumed_at<c.expires_at
  AND r.committed_at<a.expires_at
  AND r.generation>1 AND a.expected_generation=r.generation-1;

-- Historical rows do not themselves authorize a caller. Deny an ambiguous
-- fingerprint associated with multiple devices, including historical reuse.
-- This is a read-side defense, not a transactional uniqueness guarantee.
CREATE VIEW public.fixture_playback_current_key
WITH (security_invoker=true, security_barrier=true) AS
SELECT h.device_row_id,h.driver_id,h.generation,h.key_fingerprint,h.source
FROM public.fixture_playback_verified_key_history h
JOIN public.device_credential_authority a
  ON a.device_row_id=h.device_row_id AND a.driver_id=h.driver_id
 AND a.generation=h.generation AND a.revoked_at IS NULL
JOIN public.devices d
  ON d.id=a.device_row_id AND d.driver_id_text_217=a.driver_id
 AND d.status_enum_217='OPERATIVO'
WHERE NOT EXISTS(
 SELECT 1 FROM public.fixture_playback_verified_key_history x
 WHERE x.key_fingerprint=h.key_fingerprint AND x.device_row_id<>h.device_row_id
);
REVOKE ALL ON public.fixture_playback_verified_key_history,public.fixture_playback_current_key
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
-- No production schema, grant, backfill or change to the first-generation receiver.
