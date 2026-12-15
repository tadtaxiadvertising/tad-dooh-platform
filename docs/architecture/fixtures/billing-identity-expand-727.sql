-- CANDIDATE ONLY (#727): isolated test input, NOT a Prisma migration.
-- Do not apply to production; reconcile live catalog and writer cutover first.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.invoices
  -- Match Prisma AdvertiserSubscription.id (String without @db.Uuid).
  ADD COLUMN subscription_id text,
  ADD COLUMN billing_period timestamp(3) without time zone,
  ADD CONSTRAINT invoices_subscription_period_pair_chk
    CHECK ((subscription_id IS NULL) = (billing_period IS NULL));
ALTER TABLE public.advertiser_subscriptions
  ADD CONSTRAINT advertiser_subscriptions_id_advertiser_key
    UNIQUE (id, advertiser_id);
ALTER TABLE public.invoices
  ADD CONSTRAINT invoices_subscription_period_key
    UNIQUE (subscription_id, billing_period),
  ADD CONSTRAINT invoices_subscription_advertiser_fk
    FOREIGN KEY (subscription_id, advertiser_id)
    REFERENCES public.advertiser_subscriptions (id, advertiser_id)
    ON DELETE NO ACTION ON UPDATE NO ACTION;
COMMIT;
