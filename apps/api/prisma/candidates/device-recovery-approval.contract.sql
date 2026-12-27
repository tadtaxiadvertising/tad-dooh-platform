-- Disposable recovery authorization experiment. Never apply to production.
DO $guard$
BEGIN
  IF current_database()<>'tad_device_credential_fixture' OR inet_server_addr() IS NOT NULL
  THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;

-- Approval is inserted only by the synthetic trusted fixture principal.
-- It is NOT an authenticated approval writer or a device credential.
CREATE TABLE public.fixture_device_recovery_approval (
  recovery_id uuid PRIMARY KEY,
  device_row_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE RESTRICT,
  owner_id text NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT,
  actor_subject uuid NOT NULL,
  actor_entity uuid NOT NULL,
  previous_generation bigint NOT NULL CHECK (previous_generation>0),
  previous_fingerprint text NOT NULL CHECK (previous_fingerprint ~ '^[0-9a-f]{64}$'),
  source_generation bigint NOT NULL CHECK (source_generation>previous_generation),
  rotation_request uuid NOT NULL REFERENCES public.fixture_rotation_receipt(request_id) ON DELETE RESTRICT,
  target_generation bigint NOT NULL CHECK (target_generation>source_generation AND target_generation-source_generation=1),
  target_fingerprint text NOT NULL CHECK (target_fingerprint ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  CHECK (source_generation-previous_generation<=32),
  CHECK (previous_fingerprint<>target_fingerprint)
);
CREATE TABLE public.fixture_device_recovery_receipt (
  recovery_id uuid PRIMARY KEY REFERENCES public.fixture_device_recovery_approval(recovery_id) ON DELETE RESTRICT,
  rotation_request uuid NOT NULL UNIQUE REFERENCES public.fixture_rotation_receipt(request_id) ON DELETE RESTRICT,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.fixture_device_recovery_approval ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fixture_device_recovery_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_device_recovery_approval,public.fixture_device_recovery_receipt
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
CREATE TRIGGER fixture_recovery_approval_immutable BEFORE UPDATE OR DELETE ON public.fixture_device_recovery_approval
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_recovery_approval_no_truncate BEFORE TRUNCATE ON public.fixture_device_recovery_approval
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_recovery_receipt_immutable BEFORE UPDATE OR DELETE ON public.fixture_device_recovery_receipt
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_recovery_receipt_no_truncate BEFORE TRUNCATE ON public.fixture_device_recovery_receipt
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();

-- Inputs subject/entity represent an independently authenticated actor in a
-- future adapter. Here they are synthetic. Recheck classification on every
-- call, then lock device, approval and authority in the existing order.
CREATE FUNCTION public.fixture_complete_device_recovery(
  p_recovery uuid,p_subject uuid,p_entity uuid,p_device uuid,p_owner text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $recovery$
DECLARE
  classification public.auth_subject_registry%ROWTYPE;
  profile_role text;
  dev public.devices%ROWTYPE;
  a public.fixture_device_recovery_approval%ROWTYPE;
  authority public.device_credential_authority%ROWTYPE;
  saved public.fixture_device_recovery_receipt%ROWTYPE;
BEGIN
  IF p_recovery IS NULL OR p_subject IS NULL OR p_entity IS NULL
     OR p_device IS NULL OR p_owner IS NULL THEN RETURN 'DENIED'; END IF;
  SELECT * INTO classification FROM public.auth_subject_registry
    WHERE auth_subject=p_subject FOR SHARE;
  IF NOT FOUND OR classification.origin<>'ADMIN' OR classification.state<>'BOUND'
     OR classification.entity_id IS DISTINCT FROM p_entity::text THEN RETURN 'DENIED'; END IF;
  SELECT role INTO profile_role FROM public.users WHERE id=p_entity FOR SHARE;
  IF NOT FOUND OR profile_role IS DISTINCT FROM 'ADMIN' THEN RETURN 'DENIED'; END IF;
  SELECT * INTO dev FROM public.devices WHERE id=p_device FOR UPDATE;
  IF NOT FOUND OR dev.status_enum_217<>'OPERATIVO'
     OR dev.driver_id_text_217 IS DISTINCT FROM p_owner THEN RETURN 'DENIED'; END IF;
  SELECT * INTO a FROM public.fixture_device_recovery_approval WHERE recovery_id=p_recovery FOR UPDATE;
  IF NOT FOUND OR a.device_row_id<>p_device OR a.owner_id<>p_owner
     OR a.actor_subject<>p_subject OR a.actor_entity<>p_entity THEN RETURN 'DENIED'; END IF;
  SELECT * INTO authority FROM public.device_credential_authority WHERE device_row_id=p_device FOR UPDATE;
  IF NOT FOUND OR authority.driver_id<>p_owner OR authority.revoked_at IS NOT NULL
     OR authority.generation<>a.target_generation THEN RETURN 'DENIED'; END IF;
  -- The prior binding is historical, not current authority. Require exactly
  -- one matching binding and no alternative at that device/generation.
  IF (SELECT count(*) FROM public.fixture_playback_verified_key_history h
      WHERE h.device_row_id=p_device AND h.generation=a.previous_generation)<>1
     OR NOT EXISTS(SELECT 1 FROM public.fixture_playback_verified_key_history h
      WHERE h.device_row_id=p_device AND h.generation=a.previous_generation
        AND h.driver_id=p_owner AND h.key_fingerprint=a.previous_fingerprint)
  THEN RETURN 'DENIED'; END IF;
  -- The bounded interval must contain every actual revocation, same owner,
  -- no hardware replacement. Counters or missing playback keys are not proof.
  IF (SELECT count(*) FROM public.fixture_device_lifecycle_revocation l
      WHERE l.device_row_id=p_device AND l.generation>a.previous_generation
        AND l.generation<=a.source_generation
        AND l.authority_driver_id=p_owner AND l.previous_owner=p_owner
        AND l.next_owner=p_owner AND NOT l.hardware_changed)
      <>a.source_generation-a.previous_generation THEN RETURN 'DENIED'; END IF;
  -- Exact committed rotation, approved consumed proof, durable material and
  -- current reserved fingerprint. A bare rotation cannot qualify.
  IF NOT EXISTS(
    SELECT 1 FROM public.fixture_rotation_receipt r
    JOIN public.fixture_rotation_approval ra ON ra.request_id=r.request_id
      AND ra.device_row_id=r.device_row_id AND ra.driver_id=r.driver_id
      AND ra.actor_id=r.actor_id AND ra.request_hash=r.request_hash
      AND ra.expected_generation=a.source_generation
    JOIN public.fixture_possession_challenge c ON c.request_id=r.request_id
      AND c.transcript_hash=ra.request_hash
    JOIN public.fixture_rotation_challenge_material m ON m.challenge_id=c.challenge_id
    JOIN public.fixture_playback_signed_current_key k ON k.device_row_id=r.device_row_id
      AND k.driver_id=r.driver_id AND k.generation=r.generation
      AND k.key_fingerprint=c.key_fingerprint
    WHERE r.request_id=a.rotation_request AND r.device_row_id=p_device
      AND r.driver_id=p_owner AND r.generation=a.target_generation
      AND k.key_fingerprint=a.target_fingerprint AND c.consumed_at IS NOT NULL
      AND r.committed_at<=c.consumed_at AND c.consumed_at<c.expires_at
      AND r.committed_at<ra.expires_at
  ) THEN RETURN 'DENIED'; END IF;
  SELECT * INTO saved FROM public.fixture_device_recovery_receipt WHERE recovery_id=p_recovery;
  IF FOUND THEN
    IF saved.rotation_request=a.rotation_request THEN RETURN 'COMMITTED_REPLAY'; END IF;
    RETURN 'DENIED';
  END IF;
  IF a.expires_at<=clock_timestamp() OR EXISTS(
      SELECT 1 FROM public.fixture_device_recovery_receipt WHERE rotation_request=a.rotation_request)
  THEN RETURN 'DENIED'; END IF;
  INSERT INTO public.fixture_device_recovery_receipt(recovery_id,rotation_request)
  VALUES (p_recovery,a.rotation_request);
  -- Statement-level expiry check after writes; no arbitrary outer-commit TTL guarantee.
  IF a.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'Recovery approval expired' USING ERRCODE='23514';
  END IF;
  RETURN 'COMMITTED_NEW';
END
$recovery$;
REVOKE ALL ON FUNCTION public.fixture_complete_device_recovery(uuid,uuid,uuid,uuid,text)
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;

-- Read-only recovery projection, distinct from ordinary rotation confirmation.
-- Invoke from an independent committed reader, after completion transaction
-- returns. A same-transaction read can see its own writes; never publish it.
-- Snapshot evidence only: not a credential or a guarantee against subsequent
-- revocation. A future adapter authenticates the actor and fences live writes.
CREATE FUNCTION public.fixture_read_device_recovery(
  p_recovery uuid,p_subject uuid,p_entity uuid,p_device uuid,p_owner text
) RETURNS TABLE (
  version text,outcome text,recovery_id uuid,rotation_request uuid,
  device_row_id uuid,owner_id text,previous_generation text,
  previous_fingerprint text,source_generation text,generation text,fingerprint text
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $projection$
  SELECT 'TAD-DEVICE-RECOVERY-V1'::text,'COMMITTED_REPLAY'::text,
    a.recovery_id,a.rotation_request,a.device_row_id,a.owner_id,
    a.previous_generation::text,a.previous_fingerprint,
    a.source_generation::text,a.target_generation::text,a.target_fingerprint
  FROM public.fixture_device_recovery_approval a
  JOIN public.fixture_device_recovery_receipt saved ON saved.recovery_id=a.recovery_id
    AND saved.rotation_request=a.rotation_request AND saved.committed_at<a.expires_at
  JOIN public.auth_subject_registry classification ON classification.auth_subject=a.actor_subject
    AND classification.origin='ADMIN' AND classification.state='BOUND'
    AND classification.entity_id=a.actor_entity::text
  JOIN public.users profile ON profile.id=a.actor_entity AND profile.role='ADMIN'
  JOIN public.devices d ON d.id=a.device_row_id AND d.driver_id_text_217=a.owner_id
    AND d.status_enum_217='OPERATIVO'
  JOIN public.device_credential_authority authority ON authority.device_row_id=a.device_row_id
    AND authority.driver_id=a.owner_id AND authority.generation=a.target_generation
    AND authority.revoked_at IS NULL
  WHERE a.recovery_id=p_recovery AND a.actor_subject=p_subject AND a.actor_entity=p_entity
    AND a.device_row_id=p_device AND a.owner_id=p_owner
    AND EXISTS (
      SELECT 1 FROM public.fixture_rotation_receipt r
      JOIN public.fixture_rotation_approval ra ON ra.request_id=r.request_id
        AND ra.device_row_id=r.device_row_id AND ra.driver_id=r.driver_id
        AND ra.actor_id=r.actor_id AND ra.request_hash=r.request_hash
        AND ra.expected_generation=a.source_generation
      JOIN public.fixture_possession_challenge c ON c.request_id=r.request_id
        AND c.transcript_hash=ra.request_hash
      JOIN public.fixture_rotation_challenge_material m ON m.challenge_id=c.challenge_id
      JOIN public.fixture_playback_signed_current_key k ON k.device_row_id=r.device_row_id
        AND k.driver_id=r.driver_id AND k.generation=r.generation
        AND k.key_fingerprint=c.key_fingerprint
      WHERE r.request_id=a.rotation_request AND r.device_row_id=a.device_row_id
        AND r.driver_id=a.owner_id AND r.generation=a.target_generation
        AND k.key_fingerprint=a.target_fingerprint AND c.consumed_at IS NOT NULL
        AND r.committed_at<=c.consumed_at AND c.consumed_at<c.expires_at
        AND r.committed_at<ra.expires_at
    )
$projection$;
REVOKE ALL ON FUNCTION public.fixture_read_device_recovery(uuid,uuid,uuid,uuid,text)
FROM PUBLIC,anon,authenticated,service_role,fixture_device_writer,fixture_fence_executor;
