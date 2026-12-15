-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- Synthetic Auth authority, deliberately NOT auth.sessions or a claim
-- about the deployed Supabase schema. Only fixture bootstrap provisions it.
BEGIN;
CREATE TABLE billing_private_fixture.auth_operator_binding_fixture (
  auth_user_id uuid PRIMARY KEY,
  operator_id uuid NOT NULL UNIQUE,
  identity_generation uuid NOT NULL
);
CREATE TABLE billing_private_fixture.auth_session_authority_fixture (
  session_id uuid PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  valid_until timestamptz NOT NULL
);
REVOKE ALL ON billing_private_fixture.auth_operator_binding_fixture,
  billing_private_fixture.auth_session_authority_fixture FROM PUBLIC;
GRANT SELECT ON billing_private_fixture.auth_operator_binding_fixture,
  billing_private_fixture.auth_session_authority_fixture TO tad_reconcile_owner_fixture;
-- Column-level UPDATE is required for row locks. No login receives it.
GRANT UPDATE (auth_user_id) ON billing_private_fixture.auth_operator_binding_fixture
  TO tad_reconcile_owner_fixture;
GRANT UPDATE (session_id) ON billing_private_fixture.auth_session_authority_fixture
  TO tad_reconcile_owner_fixture;

-- Only the Auth-bound entrypoint is reachable from the backend login.
REVOKE EXECUTE ON FUNCTION billing_private_fixture.reconcile_from_session(uuid, uuid, uuid, uuid, integer, text)
  FROM tad_reconcile_backend_fixture;

CREATE FUNCTION billing_private_fixture.reconcile_from_auth_session(
  p_auth_user uuid, p_session uuid, p_invoice uuid, p_advertiser uuid,
  p_attempt integer, p_evidence text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  binding billing_private_fixture.auth_operator_binding_fixture%ROWTYPE;
  authority_expiry timestamptz;
BEGIN
  -- p_auth_user and p_session must originate in the trusted authenticated
  -- backend, never a request body. PostgreSQL does not verify the JWT here.
  SELECT * INTO binding FROM billing_private_fixture.auth_operator_binding_fixture
    WHERE auth_user_id = p_auth_user FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Auth session not authorized';
  END IF;
  PERFORM 1 FROM public.billing_operator_login_fixture
    WHERE operator_id = binding.operator_id
      AND identity_generation = binding.identity_generation FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Auth session not authorized';
  END IF;
  -- A missing row models sign-out; an expired row models a stale session
  -- that has not been removed. No real Auth row or policy is assumed.
  SELECT valid_until INTO authority_expiry
    FROM billing_private_fixture.auth_session_authority_fixture
    WHERE session_id = p_session AND auth_user_id = p_auth_user FOR SHARE;
  IF NOT FOUND OR authority_expiry <= clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Auth session not authorized';
  END IF;
  -- The local revocation fence, effective scope, ownership and evidence
  -- must independently pass. This path never enrolls or renews a session.
  RETURN billing_private_fixture.reconcile_from_session(
    binding.operator_id, p_session, p_invoice, p_advertiser, p_attempt, p_evidence
  );
END;
$fixture$;
REVOKE ALL ON FUNCTION billing_private_fixture.reconcile_from_auth_session(uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC;
ALTER FUNCTION billing_private_fixture.reconcile_from_auth_session(uuid, uuid, uuid, uuid, integer, text)
  OWNER TO tad_reconcile_owner_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.reconcile_from_auth_session(uuid, uuid, uuid, uuid, integer, text)
  TO tad_reconcile_backend_fixture;
COMMIT;
