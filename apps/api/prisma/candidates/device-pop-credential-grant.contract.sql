-- Disposable credential issuance/renewal experiment. Never apply to production.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;

-- This immutable challenge is separate from enrollment and rotation.
-- The trusted fixture caller generates the random nonce. No client grants.
CREATE TABLE public.fixture_pop_credential_challenge (
  challenge_id uuid PRIMARY KEY,
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  device_id text NOT NULL,
  driver_id text NOT NULL,
  generation bigint NOT NULL CHECK (generation>0),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  nonce text NOT NULL UNIQUE CHECK (nonce ~ '^[A-Za-z0-9_-]{43}$'),
  issued_at_ms bigint NOT NULL CHECK (issued_at_ms>=0),
  expires_at_ms bigint NOT NULL CHECK (expires_at_ms>issued_at_ms AND expires_at_ms-issued_at_ms=60000)
);
CREATE TABLE public.fixture_pop_credential_grant (
  challenge_id uuid PRIMARY KEY REFERENCES public.fixture_pop_credential_challenge(challenge_id) ON DELETE RESTRICT,
  committed_at_ms bigint NOT NULL CHECK (committed_at_ms>=0)
);
ALTER TABLE public.fixture_pop_credential_challenge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fixture_pop_credential_grant ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_pop_credential_challenge,public.fixture_pop_credential_grant
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
CREATE TRIGGER fixture_pop_challenge_immutable BEFORE UPDATE OR DELETE ON public.fixture_pop_credential_challenge
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_pop_challenge_no_truncate BEFORE TRUNCATE ON public.fixture_pop_credential_challenge
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_pop_grant_immutable BEFORE UPDATE OR DELETE ON public.fixture_pop_credential_grant
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_pop_grant_no_truncate BEFORE TRUNCATE ON public.fixture_pop_credential_grant
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

-- Only trusted fixture code may issue a challenge. The requested row ID
-- identifies a lookup, never an owner/key association or authorization.
CREATE FUNCTION public.fixture_issue_pop_credential_challenge(
  p_id uuid,p_device uuid,p_nonce text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $issue$
DECLARE
  d public.devices%ROWTYPE;
  a public.device_credential_authority%ROWTYPE;
  fp text;
  stamp bigint;
BEGIN
  IF p_id IS NULL OR p_device IS NULL OR p_nonce IS NULL
     OR p_nonce !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN 'DENIED'; END IF;
  SELECT * INTO d FROM public.devices WHERE id=p_device FOR UPDATE;
  IF NOT FOUND OR d.status_enum_217 IS DISTINCT FROM 'OPERATIVO'
    OR d.driver_id_text_217 IS NULL THEN RETURN 'DENIED'; END IF;
  SELECT * INTO a FROM public.device_credential_authority WHERE device_row_id=p_device FOR SHARE;
  IF NOT FOUND OR a.revoked_at IS NOT NULL OR a.driver_id IS DISTINCT FROM d.driver_id_text_217
  THEN RETURN 'DENIED'; END IF;
  SELECT k.key_fingerprint INTO fp FROM public.fixture_playback_signed_current_key k
    WHERE k.device_row_id=p_device AND k.generation=a.generation AND k.driver_id=a.driver_id;
  IF NOT FOUND OR (SELECT count(*) FROM public.fixture_playback_signed_current_key k
    WHERE k.device_row_id=p_device AND k.generation=a.generation AND k.driver_id=a.driver_id)<>1
  THEN RETURN 'DENIED'; END IF;
  stamp := floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  INSERT INTO public.fixture_pop_credential_challenge
    (challenge_id,device_row_id,device_id,driver_id,generation,fingerprint,nonce,issued_at_ms,expires_at_ms)
  VALUES(p_id,p_device,d.device_id,a.driver_id,a.generation,fp,p_nonce,stamp,stamp+60000)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'DENIED'; END IF;
  RETURN 'CHALLENGE_CREATED';
END
$issue$;

-- Parameters are TRUSTED verifier output, NOT a public request schema.
-- Cryptographic verification of the distinct issuance transcript is a
-- separate integration gate. A grant is not a JWT or a minting endpoint.
CREATE FUNCTION public.fixture_consume_pop_credential_challenge(
  p_id uuid,p_device uuid,p_hardware text,p_driver text,p_generation bigint,
  p_fingerprint text,p_nonce text,p_issued bigint,p_expires bigint
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $consume$
DECLARE
  d public.devices%ROWTYPE;
  a public.device_credential_authority%ROWTYPE;
  c public.fixture_pop_credential_challenge%ROWTYPE;
  stamp bigint;
BEGIN
  -- Existing device-first order, then authority, then challenge. No
  -- challenge-first writer may acquire these locks in the opposite order.
  SELECT * INTO d FROM public.devices WHERE id=p_device FOR UPDATE;
  IF NOT FOUND OR d.status_enum_217 IS DISTINCT FROM 'OPERATIVO'
    OR d.device_id IS DISTINCT FROM p_hardware OR d.driver_id_text_217 IS DISTINCT FROM p_driver
  THEN RETURN 'DENIED'; END IF;
  SELECT * INTO a FROM public.device_credential_authority WHERE device_row_id=p_device FOR SHARE;
  IF NOT FOUND OR a.revoked_at IS NOT NULL OR a.driver_id IS DISTINCT FROM p_driver
    OR a.generation IS DISTINCT FROM p_generation THEN RETURN 'DENIED'; END IF;
  SELECT * INTO c FROM public.fixture_pop_credential_challenge WHERE challenge_id=p_id FOR UPDATE;
  IF NOT FOUND OR c.device_row_id IS DISTINCT FROM p_device OR c.device_id IS DISTINCT FROM p_hardware
    OR c.driver_id IS DISTINCT FROM p_driver OR c.generation IS DISTINCT FROM p_generation
    OR c.fingerprint IS DISTINCT FROM p_fingerprint OR c.nonce IS DISTINCT FROM p_nonce
    OR c.issued_at_ms IS DISTINCT FROM p_issued OR c.expires_at_ms IS DISTINCT FROM p_expires
  THEN RETURN 'DENIED'; END IF;
  IF (SELECT count(*) FROM public.fixture_playback_signed_current_key k
    WHERE k.device_row_id=p_device AND k.generation=a.generation AND k.driver_id=a.driver_id)<>1
    OR NOT EXISTS(SELECT 1 FROM public.fixture_playback_signed_current_key k
    WHERE k.device_row_id=p_device AND k.generation=a.generation AND k.driver_id=a.driver_id
      AND k.key_fingerprint=c.fingerprint) THEN RETURN 'DENIED'; END IF;
  stamp := floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  IF stamp<c.issued_at_ms OR stamp>=c.expires_at_ms THEN RETURN 'DENIED'; END IF;
  INSERT INTO public.fixture_pop_credential_grant(challenge_id,committed_at_ms)
  VALUES(p_id,stamp) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'DENIED'; END IF;
  IF floor(extract(epoch FROM clock_timestamp())*1000)::bigint>=c.expires_at_ms
  THEN RAISE EXCEPTION 'Credential challenge expired during grant' USING ERRCODE='23514'; END IF;
  -- No replay grant: lost response requires fresh possession with a new
  -- challenge. Never return a bearer credential from this SQL function.
  RETURN 'COMMITTED_NEW';
END
$consume$;
REVOKE ALL ON FUNCTION public.fixture_issue_pop_credential_challenge(uuid,uuid,text),
  public.fixture_consume_pop_credential_challenge(uuid,uuid,text,text,bigint,text,text,bigint,bigint)
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
