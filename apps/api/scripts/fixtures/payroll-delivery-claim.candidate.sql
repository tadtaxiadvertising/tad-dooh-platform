-- LAB ONLY. Not a migration. Never apply to a real database.
-- A stable purpose is implicit in this table: recorded payroll settlement.
-- Template versions must not permit a second claim for the same operation.
DO $$
BEGIN
  IF current_database() <> 'tad_finance_payroll_fixture'
     OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Refused: isolated payroll fixture required';
  END IF;
END
$$;

CREATE TABLE "tad_payroll_delivery_claim_lab" (
  "claim_id" UUID PRIMARY KEY,
  "payroll_id" UUID NOT NULL,
  "ledger_id" UUID NOT NULL,
  "channel" TEXT NOT NULL CHECK ("channel" IN ('EMAIL', 'WHATSAPP')),
  "evidence_digest" TEXT NOT NULL CHECK ("evidence_digest" ~ '^[0-9a-f]{64}$'),
  "recipient_digest" TEXT NOT NULL CHECK ("recipient_digest" ~ '^[0-9a-f]{64}
  "state" TEXT NOT NULL DEFAULT 'CLAIMED'
    CHECK ("state" IN ('CLAIMED', 'ACCEPTED', 'UNKNOWN', 'FAILED_DEFINITE')),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "outcome_at" TIMESTAMPTZ,
  UNIQUE ("payroll_id", "channel"),
  CHECK (("state" = 'CLAIMED') = ("outcome_at" IS NULL))
);

-- The lab stores no phone/email or document content. Production retention,
-- foreign keys/tombstones, privileges, keyed recipient digest and key rotation
-- must be reviewed before proposing any additive production migration.
),
  "recipient_key_id" TEXT CHECK ("recipient_key_id" ~ '^[a-zA-Z0-9_-]{1,32}
  "state" TEXT NOT NULL DEFAULT 'CLAIMED'
    CHECK ("state" IN ('CLAIMED', 'ACCEPTED', 'UNKNOWN', 'FAILED_DEFINITE')),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "outcome_at" TIMESTAMPTZ,
  UNIQUE ("payroll_id", "channel"),
  CHECK (("state" = 'CLAIMED') = ("outcome_at" IS NULL))
);

-- The lab stores no phone/email or document content. Production retention,
-- foreign keys/tombstones, privileges, keyed recipient digest and key rotation
-- must be reviewed before proposing any additive production migration.
),
  "state" TEXT NOT NULL DEFAULT 'CLAIMED'
    CHECK ("state" IN ('CLAIMED', 'ACCEPTED', 'UNKNOWN', 'FAILED_DEFINITE')),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "outcome_at" TIMESTAMPTZ,
  UNIQUE ("payroll_id", "channel"),
  CHECK (("state" = 'CLAIMED') = ("outcome_at" IS NULL))
);

-- The lab stores no phone/email or document content. Production retention,
-- foreign keys/tombstones, privileges, keyed recipient digest and key rotation
-- must be reviewed before proposing any additive production migration.
