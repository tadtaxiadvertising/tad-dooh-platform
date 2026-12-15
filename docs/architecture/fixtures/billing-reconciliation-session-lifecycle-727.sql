-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- Synthetic trusted bridge capabilities, not live Supabase Auth integration.
-- Enrollment never renews, replaces or reactivates an existing session ID.
BEGIN;
CREATE ROLE tad_financial_session_enroll_fixture LOGIN NOINHERIT;
CREATE ROLE tad_financial_session_revoke_fixture LOGIN NOINHERIT;
CREATE ROLE tad_financial_session_enroll_owner_fixture NOLOGIN NOINHERIT;
CREATE ROLE tad_financial_session_revoke_owner_fixture NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA billing_private_fixture TO
  tad_financial_session_enroll_fixture, tad_financial_session_revoke_fixture,
  tad_financial_session_enroll_owner_fixture, tad_financial_session_revoke_owner_fixture;
GRANT USAGE ON SCHEMA public TO tad_financial_session_enroll_owner_fixture;

-- Unknown-session revocations must leave a durable, non-authorizing tombstone.
ALTER TABLE billing_private_fixture.financial_session_fixture
  ALTER COLUMN operator_id DROP NOT NULL,
  ALTER COLUMN identity_generation DROP NOT NULL,
  ALTER COLUMN expires_at DROP NOT NULL,
  ADD CONSTRAINT financial_session_shape_fixture CHECK (
    (operator_id IS NOT NULL AND identity_generation IS NOT NULL AND expires_at IS NOT NULL)
    OR (operator_id IS NULL AND identity_generation IS NULL AND expires_at IS NULL AND revoked_at IS NOT NULL)
  );

GRANT SELECT ON public.billing_operator_login_fixture TO tad_financial_session_enroll_owner_fixture;
GRANT UPDATE (operator_id) ON public.billing_operator_login_fixture TO tad_financial_session_enroll_owner_fixture;
GRANT SELECT, INSERT ON billing_private_fixture.financial_session_fixture
  TO tad_financial_session_enroll_owner_fixture, tad_financial_session_revoke_owner_fixture;
GRANT UPDATE (session_id) ON billing_private_fixture.financial_session_fixture
  TO tad_financial_session_enroll_owner_fixture;
GRANT UPDATE (revoked_at) ON billing_private_fixture.financial_session_fixture
  TO tad_financial_session_revoke_owner_fixture;

CREATE FUNCTION billing_private_fixture.enroll_financial_session(
  p_session uuid, p_actor uuid, p_generation uuid, p_expires timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  generation uuid;
  existing billing_private_fixture.financial_session_fixture%ROWTYPE;
  affected bigint;
BEGIN
  -- The trusted bridge must supply independently verified Auth attributes.
  -- A 15-minute cap is a fixture policy, not a live session configuration.
  IF p_session IS NULL OR p_actor IS NULL OR p_generation IS NULL
      OR p_expires IS NULL OR p_expires <= clock_timestamp()
      OR p_expires > clock_timestamp() + interval '15 minutes' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Financial session enrollment denied';
  END IF;
  SELECT identity_generation INTO generation FROM public.billing_operator_login_fixture
    WHERE operator_id = p_actor FOR SHARE;
  IF NOT FOUND OR generation IS DISTINCT FROM p_generation THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Financial session enrollment denied';
  END IF;
  INSERT INTO billing_private_fixture.financial_session_fixture
    (session_id, operator_id, identity_generation, expires_at)
    VALUES (p_session, p_actor, generation, p_expires)
    ON CONFLICT (session_id) DO NOTHING;
  GET DIAGNOSTICS affected = ROW_COUNT;
  SELECT * INTO STRICT existing FROM billing_private_fixture.financial_session_fixture
    WHERE session_id = p_session FOR SHARE;
  IF existing.revoked_at IS NOT NULL
      OR existing.operator_id IS DISTINCT FROM p_actor
      OR existing.identity_generation IS DISTINCT FROM generation
      OR existing.expires_at IS DISTINCT FROM p_expires
      OR existing.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Financial session enrollment denied';
  END IF;
  RETURN CASE WHEN affected = 1 THEN 'ENROLLED' ELSE 'EXISTING' END;
END;
$fixture$;

CREATE FUNCTION billing_private_fixture.revoke_financial_session(p_session uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  affected bigint;
BEGIN
  IF p_session IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Financial session revocation denied';
  END IF;
  -- A trusted verified revocation source may revoke an as-yet unknown ID.
  -- The conflict row lock serializes revocation with enrollment and use.
  INSERT INTO billing_private_fixture.financial_session_fixture AS s (session_id, revoked_at)
    VALUES (p_session, clock_timestamp())
    ON CONFLICT (session_id) DO UPDATE SET revoked_at = clock_timestamp()
    WHERE s.revoked_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN CASE WHEN affected = 1 THEN 'REVOKED' ELSE 'UNCHANGED' END;
END;
$fixture$;
REVOKE ALL ON FUNCTION billing_private_fixture.enroll_financial_session(uuid, uuid, uuid, timestamptz),
  billing_private_fixture.revoke_financial_session(uuid) FROM PUBLIC;
ALTER FUNCTION billing_private_fixture.enroll_financial_session(uuid, uuid, uuid, timestamptz)
  OWNER TO tad_financial_session_enroll_owner_fixture;
ALTER FUNCTION billing_private_fixture.revoke_financial_session(uuid)
  OWNER TO tad_financial_session_revoke_owner_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.enroll_financial_session(uuid, uuid, uuid, timestamptz)
  TO tad_financial_session_enroll_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.revoke_financial_session(uuid)
  TO tad_financial_session_revoke_fixture;
COMMIT;
