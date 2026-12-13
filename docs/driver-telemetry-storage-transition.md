# Driver telemetry storage transition

Status: design contract; ownership-aware writes and uploads are NOT activated by this change.

## Invariants

- Existing pending coordinates remain intact; no automatic assignment of historical rows to the currently signed-in driver.
- Local metadata is a routing hint, not proof of device possession or driver authorization. The API remains authoritative.
- Preserve capture timestamps and acknowledge only the exact committed snapshot. A failed read, blocked upgrade, incomplete receipt, or uncertain identity must not be represented as a successful sync.

## Expand

1. Open IndexedDB only after schema commit; support existing versions and blocked upgrades without deleting data. This is the scope of the accompanying change.
2. Resolve the approved device provisioning and binding contract (see #233). Do not introduce a portal-token fallback for the device-authenticated GPS endpoint.
3. Introduce an additive, independently versioned owner-scoped queue, with a stable local record ID, capture timestamp, driver/device binding, and provenance. Keep the existing store available for reconciliation. Choose the final store/version strategy only after checking old-tab and rollback compatibility.
4. Bind the capture context to the authenticated lifecycle; retain unbound data separately without assigning it to a later session. Separate local hints from server-verified binding.

## Migrate

- Inventory legacy records without changing or exporting actual coordinates. A trusted historical binding or explicit authorized reconciliation is required before any upload under a specific owner.
- Do not infer ownership from a current cookie, QR identifier, or current device assignment.
- Preserve the original records until verified durable migration/receipt. Repeated migration must be idempotent.
- Test same timestamps across owners, account/device changes, old-tab upgrade blocking, interrupted writes, late ACK, network loss, revoked credentials, and duplicate receipt replay.

## Contract and rollout

Only after isolated IndexedDB and Chromium lifecycle tests, backend device binding tests, and operational reconciliation approval: switch new capture and sync to the scoped store. Keep old records read-only for the defined reconciliation/retention period. No destructive cleanup in this phase. Measure bounded indexed reads and ACK batches at 10x volume; avoid full-store scans on each retry. No production schema changes or new permissions are authorized by this document.
