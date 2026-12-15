-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- Fresh disposable PostgreSQL with no network; trust auth is fixture-only.
BEGIN;
CREATE ROLE tad_reconcile_owner_fixture NOLOGIN NOINHERIT;
CREATE ROLE tad_operator_a_fixture LOGIN NOINHERIT;
CREATE ROLE tad_operator_b_fixture LOGIN NOINHERIT;
CREATE ROLE tad_evidence_ingest_fixture LOGIN NOINHERIT;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tad_reconcile_owner_fixture,
  tad_operator_a_fixture, tad_operator_b_fixture, tad_evidence_ingest_fixture;

CREATE TABLE public.billing_operator_login_fixture (
  login_role name PRIMARY KEY,
  operator_id uuid NOT NULL UNIQUE
);
REVOKE ALL ON public.billing_operator_login_fixture FROM PUBLIC;
GRANT SELECT ON public.billing_operator_login_fixture TO tad_reconcile_owner_fixture;

-- Only the non-login execution owner can invoke the internal helpers.
-- UPDATE on one column is required for row locking by PostgreSQL.
GRANT SELECT ON public.invoices, public.billing_delivery_fixture,
  public.billing_operator_scope_fixture, public.billing_verified_evidence_fixture,
  public.billing_send_attempt_fixture, public.billing_reconciliation_fixture
  TO tad_reconcile_owner_fixture;
GRANT UPDATE (id) ON public.invoices TO tad_reconcile_owner_fixture;
GRANT UPDATE (status) ON public.billing_delivery_fixture TO tad_reconcile_owner_fixture;
GRANT UPDATE (operator_id) ON public.billing_operator_scope_fixture TO tad_reconcile_owner_fixture;
GRANT UPDATE (evidence_ref) ON public.billing_verified_evidence_fixture TO tad_reconcile_owner_fixture;
GRANT UPDATE (correlation_id) ON public.billing_send_attempt_fixture TO tad_reconcile_owner_fixture;
GRANT INSERT ON public.billing_reconciliation_fixture TO tad_reconcile_owner_fixture;
GRANT EXECUTE ON FUNCTION public.confirm_billing_delivery_fixture(uuid, uuid, integer, uuid, text, timestamp without time zone),
  public.reconcile_verified_billing_fixture(uuid, uuid, integer, uuid, text, timestamp without time zone)
  TO tad_reconcile_owner_fixture;

-- Ingestion is a distinct trusted capability, not a provider authenticator.
GRANT INSERT ON public.billing_verified_evidence_fixture TO tad_evidence_ingest_fixture;

-- No operator ID or audit timestamp is accepted from the caller.
-- Real application auth and provider validation remain separate requirements.
CREATE FUNCTION public.reconcile_as_operator_fixture(
  p_invoice uuid, p_advertiser uuid, p_attempt integer, p_evidence text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  actor uuid;
BEGIN
  SELECT operator_id INTO actor FROM public.billing_operator_login_fixture
    WHERE login_role = session_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Operator identity unavailable';
  END IF;
  RETURN public.reconcile_verified_billing_fixture(
    p_invoice, p_advertiser, p_attempt, actor, p_evidence,
    statement_timestamp() AT TIME ZONE 'UTC'
  );
END;
$fixture$;
REVOKE ALL ON FUNCTION public.reconcile_as_operator_fixture(uuid, uuid, integer, text) FROM PUBLIC;
ALTER FUNCTION public.reconcile_as_operator_fixture(uuid, uuid, integer, text)
  OWNER TO tad_reconcile_owner_fixture;
GRANT EXECUTE ON FUNCTION public.reconcile_as_operator_fixture(uuid, uuid, integer, text)
  TO tad_operator_a_fixture, tad_operator_b_fixture;
COMMIT;
