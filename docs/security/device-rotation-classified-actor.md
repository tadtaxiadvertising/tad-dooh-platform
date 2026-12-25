# Classified administrative actor for device rotation (#233)

Unwired candidate. Reuses AUTH-013 classified business admission rather than
the financial reconciliation adapter or a second registry. Requires the
server-verified portal principal, exactly one Bearer header, disabled dev
bypass, fresh provider authentication and matching BOUND ADMIN classification
and administrative entity. The result identifies an actor only; it is not an
approval, credential, or permission to modify hardware.

The existing classified admission performs its own consistent read
transaction. It does NOT lock the identity throughout a later mutation.
A production approval writer must recheck and lock the durable admin
classification and current admin profile in the same transaction as the
approval or rotation, enforce resource policy and proof of device possession,
validate session revocation for sensitive actions, preserve existing lock
order, and use immutable approval/receipt bindings. Deny if the registry is
absent or unavailable; never fall back to email, user metadata or client
actor IDs. An authenticated replay does not authorize new token issuance.

Tests mock the classified admission boundary; they verify delegation and
fail-closed request/principal matching, not live Auth or a restored schema.
No Nest route registration, credential issuance, database changes, grants,
or deployment. Existing AUTH-015 reconciliation and release hold remain.
