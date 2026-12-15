-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- Install after the beneficiary generation fixture. Do not infer an identity
-- generation for pre-existing grants: NULL means deny until reviewed/reissued.
BEGIN;
ALTER TABLE public.billing_operator_scope_fixture
  ADD COLUMN identity_generation uuid;
GRANT UPDATE (operator_id) ON public.billing_operator_login_fixture
  TO tad_reconcile_owner_fixture;

CREATE FUNCTION billing_private_fixture.bind_scope_identity_fixture()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $fixture$
BEGIN
  SELECT identity_generation INTO NEW.identity_generation
    FROM public.billing_operator_login_fixture
    WHERE operator_id = NEW.operator_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Operator identity unavailable';
  END IF;
  RETURN NEW;
END;
$fixture$;
CREATE TRIGGER bind_scope_identity_fixture_trigger
  BEFORE INSERT ON public.billing_operator_scope_fixture
  FOR EACH ROW EXECUTE FUNCTION billing_private_fixture.bind_scope_identity_fixture();
REVOKE ALL ON FUNCTION billing_private_fixture.bind_scope_identity_fixture() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.reconcile_verified_billing_fixture(
  p_invoice uuid, p_advertiser uuid, p_attempt integer,
  p_operator uuid, p_evidence text, p_now timestamp without time zone
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public AS $fixture$
BEGIN
  -- Identity before scope: deprovisioning contends on this same row.
  PERFORM 1 FROM public.billing_operator_login_fixture
    WHERE operator_id = p_operator FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Reconciliation not authorized';
  END IF;
  PERFORM 1 FROM public.billing_operator_scope_fixture s
    JOIN public.billing_operator_login_fixture i USING (operator_id)
    WHERE s.operator_id = p_operator AND s.advertiser_id = p_advertiser
      AND s.identity_generation = i.identity_generation FOR SHARE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Reconciliation not authorized';
  END IF;
  -- Check and lock invoice ownership before consulting any evidence.
  -- A scoped caller must not distinguish valid evidence for another tenant
  -- from missing evidence or a nonexistent invoice.
  PERFORM 1 FROM public.invoices
    WHERE id = p_invoice AND advertiser_id = p_advertiser FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Invoice unavailable';
  END IF;
  PERFORM 1 FROM public.billing_verified_evidence_fixture e
    JOIN public.billing_send_attempt_fixture s
      ON (e.invoice_id, e.attempt_count, e.correlation_id) =
         (s.invoice_id, s.attempt_count, s.correlation_id)
    WHERE e.evidence_ref = p_evidence AND e.invoice_id = p_invoice
      AND e.attempt_count = p_attempt AND e.accepted FOR SHARE OF e, s;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Verified matching evidence required';
  END IF;
  RETURN public.confirm_billing_delivery_fixture(
    p_invoice, p_advertiser, p_attempt, p_operator, p_evidence, p_now
  );
END;
$fixture$;

-- Replacement preserves the existing grants and SECURITY INVOKER boundary.
REVOKE ALL ON FUNCTION public.reconcile_verified_billing_fixture(uuid, uuid, integer, uuid, text, timestamp without time zone) FROM PUBLIC;
COMMIT;
