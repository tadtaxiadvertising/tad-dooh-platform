# Device lifecycle writer inventory (#233)

Reviewed source revision f7c1900b309d6c64b9feef66bf3dd9e9447f8241.
This is a bounded static inventory, not proof of the complete deployed write
surface. The authority schema from #1078 is still a candidate.

| Writer | Authority impact |
| --- | --- |
| device-admin.controller.ts createDevice / updateDevice | Initial active status; direct owner/status changes |
| device-admin.controller.ts updateDeviceProfile | Status and nested driver create/update |
| device.service.ts approveDevice | Explicit activation |
| device.service.ts registerDevice / heartbeat | Pending enrollment; ordinary liveness only |
| fleet.service.ts registerDeviceByAdmin | Active status, nested owner connection/creation |
| drivers.service.ts assignDevice / unlinkDevice | Owner changes; driver-row transaction locks and CAS |
| monitoring.service.ts checkOfflineDevices | Previously set BLOQUEADO from stale lastSeen; separate connectivity in this PR |
| fleet-monitor.service.ts checkFleetConnectivity | Connectivity only |
| analytics.service.ts | Pending enrollment and position/liveness |
| simulation.service.ts and seed/cleanup scripts | Destructive/synthetic writers; isolate and exclude production |

The guard checks OPERATIVO, not online state. A stale heartbeat is not an
authorization revocation. Do not auto-reactivate any existing BLOQUEADO rows:
their provenance is ambiguous and requires operator review. The pilot alert
query must track stale offline devices rather than administrative status.
Explicit administrative blocking and subscription policy remain unchanged.

Before authority cutover, trace nested Prisma writes, raw SQL, background jobs,
external operator scripts, database triggers and deployed versions. Reconcile
lock order with existing driver-row locks; integrate only authorized lifecycle
transitions and durable receipts. Validate concurrent owner/status changes and
guard-to-write fencing against a restored schema. Never rotate generations for
heartbeat/GPS/lastSeen updates, and never infer an authorized owner from
telemetry. No production data or permissions were changed by this inventory.
