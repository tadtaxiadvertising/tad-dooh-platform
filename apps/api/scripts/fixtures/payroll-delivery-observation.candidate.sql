-- LAB ONLY. Never apply to a production database.
DO $$
BEGIN
  IF current_database() <> 'tad_finance_payroll_fixture'
     OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Refused: isolated payroll fixture required';
  END IF;
END
$$;

-- One provider message identity can belong to only one reservation.
CREATE TABLE "tad_payroll_delivery_message_lab" (
  "claim_id" UUID PRIMARY KEY
    REFERENCES "tad_payroll_delivery_claim_lab" ("claim_id") ON DELETE RESTRICT,
  "provider_message_digest" TEXT NOT NULL UNIQUE
    CHECK ("provider_message_digest" ~ '^[0-9a-f]{64}$')
);

-- Immutable through the candidate API. Provider event deduplication is global.
CREATE TABLE "tad_payroll_delivery_observation_lab" (
  "provider_event_digest" TEXT PRIMARY KEY
    CHECK ("provider_event_digest" ~ '^[0-9a-f]{64}$'),
  "claim_id" UUID NOT NULL
    REFERENCES "tad_payroll_delivery_message_lab" ("claim_id") ON DELETE RESTRICT,
  "outcome" TEXT NOT NULL
    CHECK ("outcome" IN ('ACCEPTED', 'DELIVERED', 'FAILED_DEFINITE')),
  "observed_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "tad_payroll_delivery_observation_claim_idx"
  ON "tad_payroll_delivery_observation_lab" ("claim_id");

-- Production would require authenticated provider evidence, a stable scoped
-- message/event identity, restricted privileges and retention review.
