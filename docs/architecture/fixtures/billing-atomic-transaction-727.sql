-- ISOLATED PROOF ONLY (#727). Not a Prisma migration or production RPC.
-- The application implementation must preserve these invariants; do not deploy this function.
BEGIN;
CREATE TABLE public.billing_delivery_fixture (
  invoice_id uuid PRIMARY KEY REFERENCES public.invoices(id) ON DELETE NO ACTION,
  status text NOT NULL CHECK (status = 'PENDING'),
  number_of_screens integer NOT NULL,
  monthly_rate double precision NOT NULL,
  tax_rate double precision NOT NULL
);

CREATE FUNCTION public.bill_subscription_fixture(
  p_subscription text,
  p_advertiser uuid,
  p_period timestamp without time zone,
  p_now timestamp without time zone,
  p_invoice uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fixture$
DECLARE
  s public.advertiser_subscriptions%ROWTYPE;
  existing uuid;
  amount double precision;
  tax double precision;
BEGIN
  IF p_subscription IS NULL OR p_advertiser IS NULL OR p_period IS NULL
    OR p_now IS NULL OR p_invoice IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Missing billing identity';
  END IF;

  -- Serialize only the subscription, then read authoritative terms under lock.
  SELECT * INTO s FROM public.advertiser_subscriptions
    WHERE id = p_subscription AND advertiser_id = p_advertiser FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Subscription unavailable';
  END IF;

  -- Replay before checking the current period/status: an issued old cycle
  -- must never be converted into a new bill by a retry.
  SELECT i.id INTO existing FROM public.invoices i
    WHERE i.subscription_id = p_subscription
      AND i.advertiser_id = p_advertiser AND i.billing_period = p_period;
  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.billing_delivery_fixture d
                   WHERE d.invoice_id = existing) THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Delivery reconciliation required';
    END IF;
    RETURN existing;
  END IF;

  -- Candidate due-only policy: intentional early billing remains a separate decision.
  IF s.status <> 'ACTIVE' OR s.next_billing_date <> p_period OR p_period > p_now THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Period not eligible';
  END IF;

  amount := s.number_of_screens * s.monthly_rate;
  tax := amount * s.tax_rate;
  UPDATE public.advertiser_subscriptions
    SET next_billing_date = p_period + interval '1 month', updated_at = p_now
    WHERE id = s.id AND advertiser_id = s.advertiser_id;

  INSERT INTO public.invoices
    (id, advertiser_id, issue_date, due_date, subtotal, tax_amount, total_amount,
     status, updated_at, subscription_id, billing_period)
    VALUES (p_invoice, s.advertiser_id, p_now, p_now + interval '30 days',
      amount, tax, amount + tax, 'PENDING', p_now, s.id, p_period);

  INSERT INTO public.billing_delivery_fixture
    (invoice_id, status, number_of_screens, monthly_rate, tax_rate)
    VALUES (p_invoice, 'PENDING', s.number_of_screens, s.monthly_rate, s.tax_rate);

  RETURN p_invoice;
END;
$fixture$;
REVOKE ALL ON FUNCTION public.bill_subscription_fixture(text, uuid, timestamp without time zone, timestamp without time zone, uuid) FROM PUBLIC;
COMMIT;
