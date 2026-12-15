-- ISOLATED PROOF ONLY (#727). Not a production migration or RPC.
-- Evidence and operator identity are synthetic trusted inputs in this fixture.
-- No provider integration, authorization boundary, or automatic requeue.
BEGIN;
CREATE TABLE public.billing_reconciliation_fixture (
  invoice_id uuid PRIMARY KEY REFERENCES public.billing_delivery_fixture(invoice_id) ON DELETE NO ACTION,
  attempt_count integer NOT NULL CHECK (attempt_count BETWEEN 1 AND 3),
  operator_id uuid NOT NULL,
  evidence_ref text NOT NULL UNIQUE CHECK (length(evidence_ref) BETWEEN 1 AND 200),
  confirmed_at timestamp(3) without time zone NOT NULL
);

-- Only positive, independently verified relay acceptance can close uncertainty.
-- A missing record or negative search is not proof that mail was not sent.
CREATE FUNCTION public.confirm_billing_delivery_fixture(
  p_invoice uuid, p_advertiser uuid, p_attempt integer,
  p_operator uuid, p_evidence text, p_now timestamp without time zone
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public AS $fixture$
DECLARE
  d public.billing_delivery_fixture%ROWTYPE;
  prior public.billing_reconciliation_fixture%ROWTYPE;
BEGIN
  IF p_invoice IS NULL OR p_advertiser IS NULL OR p_attempt IS NULL
    OR p_operator IS NULL OR p_evidence IS NULL OR p_now IS NULL
    OR p_attempt NOT BETWEEN 1 AND 3
    OR length(p_evidence) NOT BETWEEN 1 AND 200
    OR btrim(p_evidence) = '' OR p_evidence ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid reconciliation evidence';
  END IF;

  PERFORM 1 FROM public.invoices
    WHERE id = p_invoice AND advertiser_id = p_advertiser FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Invoice unavailable';
  END IF;
  SELECT * INTO d FROM public.billing_delivery_fixture
    WHERE invoice_id = p_invoice FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Delivery unavailable';
  END IF;

  SELECT * INTO prior FROM public.billing_reconciliation_fixture
    WHERE invoice_id = p_invoice;
  IF FOUND THEN
    IF prior.attempt_count = p_attempt AND prior.operator_id = p_operator
      AND prior.evidence_ref = p_evidence AND d.status = 'SENT'
      AND d.attempt_count = p_attempt THEN
      RETURN 'REPLAYED';
    END IF;
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Reconciliation conflict';
  END IF;
  IF d.status <> 'UNCERTAIN' OR d.attempt_count <> p_attempt THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Delivery not eligible';
  END IF;

  INSERT INTO public.billing_reconciliation_fixture
    (invoice_id, attempt_count, operator_id, evidence_ref, confirmed_at)
    VALUES (p_invoice, p_attempt, p_operator, p_evidence, p_now);
  UPDATE public.billing_delivery_fixture SET status = 'SENT'
    WHERE invoice_id = p_invoice;
  RETURN 'CONFIRMED';
END;
$fixture$;

CREATE FUNCTION public.guard_billing_reconciliation_fixture()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Reconciliation audit is append only';
END;
$fixture$;
CREATE TRIGGER billing_reconciliation_append_only_fixture
  BEFORE UPDATE OR DELETE ON public.billing_reconciliation_fixture
  FOR EACH ROW EXECUTE FUNCTION public.guard_billing_reconciliation_fixture();

REVOKE ALL ON public.billing_reconciliation_fixture FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_billing_delivery_fixture(uuid, uuid, integer, uuid, text, timestamp without time zone) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.guard_billing_reconciliation_fixture() FROM PUBLIC;
COMMIT;
