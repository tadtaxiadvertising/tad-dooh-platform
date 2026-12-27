-- Disposable alternative to the standalone binding table from #1106.
-- Never apply both: the view uses the same interface/name and relies on the
-- immutable first-key receipt and approved driver, without a second writer.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE VIEW public.device_playback_first_key_binding
WITH (security_invoker=true, security_barrier=true) AS
SELECT r.device_row_id,a.driver_id,r.generation,r.key_fingerprint
FROM public.fixture_first_key_receipt r
JOIN public.fixture_first_key_approval a
  ON a.approval_id=r.approval_id
 AND a.device_row_id=r.device_row_id
 AND a.key_fingerprint=r.key_fingerprint
WHERE r.generation=1;
REVOKE ALL ON public.device_playback_first_key_binding
FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;
-- Approval expiry does not expire a committed credential; the authority
-- generation and lifecycle revocation fence remain mandatory at receipt time.
