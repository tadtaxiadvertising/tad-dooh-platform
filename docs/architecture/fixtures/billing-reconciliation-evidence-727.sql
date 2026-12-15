-- ISOLATED PROOF ONLY (#727). Not a production migration or RPC.
-- Install before new attempts. Do not manufacture identities for old sends.
-- Trusted fixture seeds stand in for authenticated operators/provider evidence.
BEGIN;
CREATE TABLE public.billing_send_attempt_fixture (
  invoice_id uuid NOT NULL REFERENCES public.billing_delivery_fixture(invoice_id),
  attempt_count integer NOT NULL CHECK (attempt_count BETWEEN 1 AND 3),
  correlation_id uuid NOT NULL UNIQUE,
  PRIMARY KEY (invoice_id, attempt_count),
  UNIQUE (invoice_id, attempt_count, correlation_id)
);
CREATE TABLE public.billing_operator_scope_fixture (
  operator_id uuid NOT NULL,
  advertiser_id uuid NOT NULL,
  PRIMARY KEY (operator_id, advertiser_id)
);
CREATE TABLE public.billing_verified_evidence_fixture (
  evidence_ref text PRIMARY KEY CHECK (length(evidence_ref) BETWEEN 1 AND 200),
  invoice_id uuid NOT NULL,
  attempt_count integer NOT NULL,
  correlation_id uuid NOT NULL,
  accepted boolean NOT NULL CHECK (accepted),
  FOREIGN KEY (invoice_id, attempt_count, correlation_id)
    REFERENCES public.billing_send_attempt_fixture(invoice_id, attempt_count, correlation_id)
);

-- Record correlation in the same transaction that enters SENDING, before SMTP.
CREATE FUNCTION public.record_billing_send_attempt_fixture()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  IF OLD.status = 'CLAIMED' AND NEW.status = 'SENDING' THEN
    INSERT INTO public.billing_send_attempt_fixture
      (invoice_id, attempt_count, correlation_id)
      VALUES (NEW.invoice_id, NEW.attempt_count, NEW.lease_token);
  END IF;
  RETURN NEW;
END;
$fixture$;
CREATE TRIGGER billing_send_attempt_fixture_trigger
  AFTER UPDATE ON public.billing_delivery_fixture
  FOR EACH ROW EXECUTE FUNCTION public.record_billing_send_attempt_fixture();

CREATE TRIGGER billing_send_attempt_append_only_fixture
  BEFORE UPDATE OR DELETE ON public.billing_send_attempt_fixture
  FOR EACH ROW EXECUTE FUNCTION public.guard_billing_reconciliation_fixture();
CREATE TRIGGER billing_evidence_append_only_fixture
  BEFORE UPDATE OR DELETE ON public.billing_verified_evidence_fixture
  FOR EACH ROW EXECUTE FUNCTION public.guard_billing_reconciliation_fixture();

-- The actor must come from trusted authentication, not a request body.
-- The evidence table must be written only by a verified provider ingestion path.
CREATE FUNCTION public.reconcile_verified_billing_fixture(
  p_invoice uuid, p_advertiser uuid, p_attempt integer,
  p_operator uuid, p_evidence text, p_now timestamp without time zone
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public AS $fixture$
BEGIN
  PERFORM 1 FROM public.billing_operator_scope_fixture
    WHERE operator_id = p_operator AND advertiser_id = p_advertiser FOR SHARE;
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

REVOKE ALL ON public.billing_send_attempt_fixture, public.billing_operator_scope_fixture,
  public.billing_verified_evidence_fixture FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_billing_send_attempt_fixture() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reconcile_verified_billing_fixture(uuid, uuid, integer, uuid, text, timestamp without time zone) FROM PUBLIC;
COMMIT;
