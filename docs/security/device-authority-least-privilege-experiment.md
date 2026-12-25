# Device authority: least-privilege boundary experiment

This is a disposable fixture comparison, not a migration, deployment decision,
or approval of SECURITY DEFINER in production. The earlier invoker fence
deliberately fails when RLS hides authority rows. This alternative uses a
single revocation-only trigger with a dedicated NOLOGIN, NOINHERIT,
NOBYPASSRLS, non-table-owner role, fixed pg_catalog search_path, explicit RLS
and column grants. The ordinary device writer has no direct authority access.
The executor cannot issue, un-revoke, change owner, insert or delete authority.

A SECURITY DEFINER function is a privileged boundary. Its owner can change
its implementation; the role must remain inaccessible to runtime users.
An all-row SELECT policy for the executor is intentional so no authority row
is hidden, but policy drift or disabling triggers can defeat revocation.
This fixture does NOT establish safety against those changes or privileged
owners; production must attest policy/function/trigger/grant configuration,
prevent untrusted DDL and test policy drift. No new application endpoint is
authorized by this experiment. The function only executes as a trigger on the
reviewed devices relation; direct client EXECUTE is denied.

Compare with an explicit authorized transaction writer with invoker privileges.
That alternative is easier to audit when every lifecycle writer is centralized;
the trigger experiment offers defense against distributed direct writers.
Neither design establishes caller authorization, credential issuance,
durable receipts, race-free proof ingestion, or real schema compatibility.
Require independent security review, actual principal evidence, restored
schema and concurrency tests before deciding. Never grant runtime BYPASSRLS.
Preserve offline queues and all financial history. Keep #1079 and production
readiness gates independent.
