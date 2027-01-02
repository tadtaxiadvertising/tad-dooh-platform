-- Read-only aggregate. Approved restored copy or isolated fixture only.
-- Exact reference equality matches the canonical reader. Do not normalize.
-- No reference values, driver IDs, or other record-level data are returned.
WITH duplicate_groups AS (
  SELECT count(*) AS n
  FROM "payroll_payments"
  WHERE "reference_num" IS NOT NULL
  GROUP BY "reference_num"
  HAVING count(*) > 1
)
SELECT json_build_object(
  'total_rows', (SELECT count(*) FROM "payroll_payments"),
  'null_references', (SELECT count(*) FROM "payroll_payments"
    WHERE "reference_num" IS NULL),
  'blank_references', (SELECT count(*) FROM "payroll_payments"
    WHERE "reference_num" IS NOT NULL AND "reference_num" ~ '^[[:space:]]*$'),
  'paid_without_reference', (SELECT count(*) FROM "payroll_payments"
    WHERE "status" = 'PAID'
      AND ("reference_num" IS NULL OR "reference_num" ~ '^[[:space:]]*$')),
  'duplicate_groups', (SELECT count(*) FROM duplicate_groups),
  'duplicate_rows', (SELECT COALESCE(sum(n), 0) FROM duplicate_groups)
);
