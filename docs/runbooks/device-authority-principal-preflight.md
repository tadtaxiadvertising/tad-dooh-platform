# Device authority configured-principal preflight

Private operator diagnostic; no route, startup hook, polling, migration or grant.
Use the compiled PrismaService constructor rather than a separate connection
string or the Supabase dashboard. The diagnostic launches a separate process
with the existing API environment. It deliberately does not invoke onModuleInit
or bootstrap Nest. It runs one static catalog-only SELECT, disconnects, and
emits only bounded metadata through an allowlisted IPC report. Child logs and
raw errors are not forwarded because they may contain connection information.
Failure, signal or timeout yields UNVERIFIED and nonzero exit; no retries.

After independent operator verification of the target and the exact audited
image/revision, use the existing private operator shell in the API container
at /app/apps/api (only if this reviewed script is present):

```sh
node scripts/device-authority-principal-preflight.cjs --operator-read-only
```

Do not deploy solely to obtain this script; if absent use the static SELECT
in the script through the existing approved private runtime diagnostic channel.
Do not copy a DATABASE_URL, change environment, use SET ROLE, or expose output
publicly. Record revision, environment, UTC, and independently verified target
privately. This new connection demonstrates the configured constructor's
principal, not an already-open production session or all deployment replicas.
Actual deployed evidence must be collected separately; CI uses synthetic rows.

Ten named relations include proposed authority/approval/receipt names, not a
claim that those names form a deployed schema. Missing relations have null
privileges. Table and column grants, ownership/inherited ownership, schema
CREATE, role flags and RLS-active are separate facts. RLS policies, role
membership, function execution grants and all lifecycle writers require
additional review before a production permission design. Never treat
CATALOG_EVIDENCE_ONLY as approval: deploymentAuthorized is always false.
No secrets, business rows, database URL, raw logs or production writes.
