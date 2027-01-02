-- LAB ONLY. Never execute against a real database.
-- Atomic non-concurrent index construction for the disposable fixture.
-- This is not a production migration or an approved rollout command.
DO $$
BEGIN
  IF current_database() <> 'tad_finance_payroll_fixture'
     OR inet_server_addr() IS NOT NULL THEN
    RAISE EXCEPTION 'Refused: isolated payroll fixture required';
  END IF;
  CREATE UNIQUE INDEX "tad_payroll_reference_unique_lab"
    ON "payroll_payments" ("reference_num");
END
$$;
