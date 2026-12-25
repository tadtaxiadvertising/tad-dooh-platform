# Transactional classified admin rotation fence

Fixture-only follow-up to #1082 and #1083. Uses the existing AUTH-011 registry
candidate unchanged and a reduced users table, with synthetic classified actors.
The wrapper assumes a server-verified actor, then locks the registry row and
admin profile using FOR SHARE before calling the existing rotation contract.
The database locks are held through the same transaction. The test exercises
both actual lock orders: revocation first denies rotation, rotation first
commits once and subsequent revoked-actor replay denies. It also tests absent
or mismatched classification and a demoted profile.

The latter ordering does not revoke a device credential already authorized by a
previously valid administrator; that is a separate lifecycle/policy decision.
No token is issued by the fixture. Fresh provider identity and live session
revocation remain separate from database classification. No runtime grants or
production schema changes. The experiment does not cover every external
writer, concurrent profile change, deadlocks or distributed Auth revocation.
The actual principal, session and resource policy, restored schema, lock order
with driver/device writers, and permission boundary must be verified before
integration. Do not run this contract against a live database.
