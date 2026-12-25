-- EXPAND candidate only: not a Prisma migration or an approved production change.
-- Verify real column types, permissions, backups and every device writer first.
CREATE TABLE public.device_credential_authority (
  device_row_id uuid PRIMARY KEY REFERENCES public.devices(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  driver_id text NOT NULL REFERENCES public.drivers(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  generation bigint NOT NULL CHECK (generation > 0),
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.device_credential_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.device_credential_authority FROM PUBLIC, anon, authenticated;
-- No runtime grant, automatic enrollment, credential material or existing-row backfill.
-- All future transitions require an authorized transactional writer and audit receipt.
