-- Disposable fixture only; not an applied migration or challenge issuer.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE TABLE public.fixture_rotation_challenge_material (
  challenge_id uuid PRIMARY KEY REFERENCES public.fixture_possession_challenge(challenge_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  nonce text NOT NULL UNIQUE CHECK (nonce ~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$'),
  issued_at_ms bigint NOT NULL CHECK (issued_at_ms BETWEEN 0 AND 253402300799999)
);
ALTER TABLE public.fixture_rotation_challenge_material ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_rotation_challenge_material
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
CREATE TRIGGER fixture_rotation_material_immutable BEFORE UPDATE OR DELETE ON public.fixture_rotation_challenge_material
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_rotation_material_no_truncate BEFORE TRUNCATE ON public.fixture_rotation_challenge_material
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

-- Validate the material against the already inserted challenge at issuance.
-- The cryptographic verifier still checks the complete canonical transcript.
CREATE FUNCTION public.fixture_check_rotation_material()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $check$
DECLARE c public.fixture_possession_challenge%ROWTYPE;
DECLARE a public.fixture_rotation_approval%ROWTYPE;
DECLARE expires_ms bigint;
BEGIN
  SELECT * INTO STRICT c FROM public.fixture_possession_challenge WHERE challenge_id=NEW.challenge_id;
  SELECT * INTO STRICT a FROM public.fixture_rotation_approval WHERE request_id=c.request_id;
  expires_ms := (extract(epoch FROM c.expires_at)*1000)::bigint;
  IF c.consumed_at IS NOT NULL
     OR c.nonce_hash IS DISTINCT FROM encode(sha256(decode(translate(NEW.nonce,'-_','+/')||'=','base64')),'hex')
     OR c.transcript_hash IS DISTINCT FROM a.request_hash
     OR c.expires_at>a.expires_at
     OR expires_ms<=NEW.issued_at_ms
     OR expires_ms-NEW.issued_at_ms>300000
     OR NEW.issued_at_ms>(extract(epoch FROM clock_timestamp())*1000)::bigint
  THEN RAISE EXCEPTION 'ROTATION_MATERIAL_MISMATCH' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$check$;
CREATE TRIGGER fixture_rotation_material_check BEFORE INSERT ON public.fixture_rotation_challenge_material
FOR EACH ROW EXECUTE FUNCTION public.fixture_check_rotation_material();
REVOKE ALL ON FUNCTION public.fixture_check_rotation_material()
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
