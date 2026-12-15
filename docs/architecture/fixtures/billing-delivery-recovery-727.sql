-- ISOLATED PROOF ONLY (#727). Not an executable Prisma migration or production RPC.
-- Synthetic times and lease tokens are test inputs. No SMTP or storage access.
BEGIN;
ALTER TABLE public.billing_delivery_fixture
  DROP CONSTRAINT billing_delivery_fixture_status_check,
  ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_until timestamp(3) without time zone,
  ADD CONSTRAINT billing_delivery_state_check CHECK (
    status IN ('PENDING', 'CLAIMED', 'SENDING', 'SENT', 'UNCERTAIN', 'FAILED')
    AND (
      (status IN ('CLAIMED', 'SENDING') AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
      OR
      (status IN ('PENDING', 'SENT', 'UNCERTAIN', 'FAILED') AND lease_token IS NULL AND lease_until IS NULL)
    )
  );

CREATE FUNCTION public.guard_billing_terms_fixture() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  IF ROW(NEW.invoice_id, NEW.number_of_screens, NEW.monthly_rate, NEW.tax_rate)
    IS DISTINCT FROM ROW(OLD.invoice_id, OLD.number_of_screens, OLD.monthly_rate, OLD.tax_rate) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Original billing terms cannot change';
  END IF;
  RETURN NEW;
END;
$fixture$;
CREATE TRIGGER billing_terms_immutable_fixture
  BEFORE UPDATE ON public.billing_delivery_fixture
  FOR EACH ROW EXECUTE FUNCTION public.guard_billing_terms_fixture();

-- One winner. Count attempts on acquisition, not only on send.
CREATE FUNCTION public.claim_billing_delivery_fixture(
  p_invoice uuid, p_token uuid, p_now timestamp without time zone
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  UPDATE public.billing_delivery_fixture
    SET status = 'CLAIMED', attempt_count = attempt_count + 1,
        lease_token = p_token, lease_until = p_now + interval '5 minutes'
    WHERE invoice_id = p_invoice AND status = 'PENDING' AND attempt_count < 3
      AND p_token IS NOT NULL AND p_now IS NOT NULL;
  RETURN FOUND;
END;
$fixture$;

-- Persist SENDING before invoking an external transport.
CREATE FUNCTION public.start_billing_send_fixture(
  p_invoice uuid, p_token uuid, p_now timestamp without time zone
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  UPDATE public.billing_delivery_fixture SET status = 'SENDING'
    WHERE invoice_id = p_invoice AND status = 'CLAIMED'
      AND lease_token = p_token AND lease_until > p_now;
  RETURN FOUND;
END;
$fixture$;

-- Only a definitive transport result may be acknowledged or retried.
-- Unknown outcome is quarantined; automatic resend could duplicate delivery.
CREATE FUNCTION public.finish_billing_send_fixture(
  p_invoice uuid, p_token uuid, p_now timestamp without time zone, p_outcome text
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('SENT', 'NOT_SENT', 'UNKNOWN') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid delivery outcome';
  END IF;
  UPDATE public.billing_delivery_fixture SET
    status = CASE
      WHEN p_outcome = 'SENT' THEN 'SENT'
      WHEN p_outcome = 'UNKNOWN' THEN 'UNCERTAIN'
      WHEN attempt_count >= 3 THEN 'FAILED'
      ELSE 'PENDING'
    END,
    lease_token = NULL, lease_until = NULL
    WHERE invoice_id = p_invoice AND status = 'SENDING'
      AND lease_token = p_token AND lease_until > p_now;
  RETURN FOUND;
END;
$fixture$;

-- Safe recovery before transport; after transport begins, outcome is uncertain.
CREATE FUNCTION public.recover_billing_delivery_fixture(
  p_invoice uuid, p_now timestamp without time zone
) RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fixture$
BEGIN
  UPDATE public.billing_delivery_fixture SET
    status = CASE
      WHEN status = 'SENDING' THEN 'UNCERTAIN'
      WHEN attempt_count >= 3 THEN 'FAILED'
      ELSE 'PENDING'
    END,
    lease_token = NULL, lease_until = NULL
    WHERE invoice_id = p_invoice AND status IN ('CLAIMED', 'SENDING')
      AND lease_until <= p_now;
  RETURN FOUND;
END;
$fixture$;

REVOKE ALL ON FUNCTION public.guard_billing_terms_fixture() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_billing_delivery_fixture(uuid, uuid, timestamp without time zone) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.start_billing_send_fixture(uuid, uuid, timestamp without time zone) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finish_billing_send_fixture(uuid, uuid, timestamp without time zone, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.recover_billing_delivery_fixture(uuid, timestamp without time zone) FROM PUBLIC;
COMMIT;
