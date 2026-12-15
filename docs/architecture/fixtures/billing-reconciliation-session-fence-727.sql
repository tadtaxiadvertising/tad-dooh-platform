-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- Synthetic sessions are enrolled and revoked only by trusted fixture
-- bootstrap. This does not implement Supabase session validation or issuance.
BEGIN;
CREATE TABLE billing_private_fixture.financial_session_fixture (
  session_id uuid PRIMARY KEY,
  operator_id uuid NOT NULL,
  identity_generation uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
REVOKE ALL ON billing_private_fixture.financial_session_fixture FROM PUBLIC;
GRANT SELECT ON billing_private_fixture.financial_session_fixture
  TO tad_reconcile_owner_fixture;
-- UPDATE privilege on one column is needed by FOR SHARE, not exposed to login.
GRANT UPDATE (session_id) ON billing_private_fixture.financial_session_fixture
  TO tad_reconcile_owner_fixture;

-- Remove sessionless entrypoints from login roles at this fixture stage.
REVOKE EXECUTE ON FUNCTION billing_private_fixture.reconcile_from_backend(uuid, uuid, uuid, integer, text)
  FROM tad_reconcile_backend_fixture;
REVOKE EXECUTE ON FUNCTION public.reconcile_as_operator_fixture(uuid, uuid, integer, text)
  FROM tad_operator_a_fixture, tad_operator_b_fixture;

CREATE FUNCTION billing_private_fixture.reconcile_from_session(
  p_actor uuid, p_session uuid, p_invoice uuid, p_advertiser uuid,
  p_attempt integer, p_evidence text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  generation uuid;
  session_row billing_private_fixture.financial_session_fixture%ROWTYPE;
BEGIN
  -- Lock order: identity, session, scope, invoice, evidence, delivery.
  SELECT identity_generation INTO generation FROM public.billing_operator_login_fixture
    WHERE operator_id = p_actor FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Financial session not authorized';
  END IF;
  SELECT * INTO session_row FROM billing_private_fixture.financial_session_fixture
    WHERE session_id = p_session AND operator_id = p_actor FOR SHARE;
  IF NOT FOUND OR session_row.identity_generation IS DISTINCT FROM generation
      OR session_row.revoked_at IS NOT NULL
      OR session_row.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Financial session not authorized';
  END IF;
  RETURN public.reconcile_verified_billing_fixture(
    p_invoice, p_advertiser, p_attempt, p_actor, p_evidence,
    statement_timestamp() AT TIME ZONE 'UTC'
  );
END;
$fixture$;
REVOKE ALL ON FUNCTION billing_private_fixture.reconcile_from_session(uuid, uuid, uuid, uuid, integer, text) FROM PUBLIC;
ALTER FUNCTION billing_private_fixture.reconcile_from_session(uuid, uuid, uuid, uuid, integer, text)
  OWNER TO tad_reconcile_owner_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.reconcile_from_session(uuid, uuid, uuid, uuid, integer, text)
  TO tad_reconcile_backend_fixture;
COMMIT;
