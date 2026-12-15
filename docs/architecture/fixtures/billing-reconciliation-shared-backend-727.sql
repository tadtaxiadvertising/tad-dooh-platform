-- ISOLATED PROOF ONLY (#727). Never apply to a live database.
-- The backend login is a trusted server capability, NOT a human identity.
-- A holder of this login can assert any actor. Only the authenticated
-- backend adapter may use it; this fixture does not prove that boundary.
BEGIN;
CREATE ROLE tad_reconcile_backend_fixture LOGIN NOINHERIT;
CREATE SCHEMA billing_private_fixture;
REVOKE ALL ON SCHEMA billing_private_fixture FROM PUBLIC;
GRANT USAGE ON SCHEMA billing_private_fixture TO
  tad_reconcile_owner_fixture, tad_reconcile_backend_fixture;

CREATE FUNCTION billing_private_fixture.reconcile_from_backend(
  p_actor uuid, p_invoice uuid, p_advertiser uuid, p_attempt integer,
  p_evidence text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
BEGIN
  IF p_actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Operator identity unavailable';
  END IF;
  RETURN public.reconcile_verified_billing_fixture(
    p_invoice, p_advertiser, p_attempt, p_actor, p_evidence,
    statement_timestamp() AT TIME ZONE 'UTC'
  );
END;
$fixture$;
REVOKE ALL ON FUNCTION billing_private_fixture.reconcile_from_backend(uuid, uuid, uuid, integer, text) FROM PUBLIC;
ALTER FUNCTION billing_private_fixture.reconcile_from_backend(uuid, uuid, uuid, integer, text)
  OWNER TO tad_reconcile_owner_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.reconcile_from_backend(uuid, uuid, uuid, integer, text)
  TO tad_reconcile_backend_fixture;
COMMIT;
