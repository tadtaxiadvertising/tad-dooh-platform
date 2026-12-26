# OPS-002 full-prefix native diagnostic

PR #1102 failed twice on identical head 1938045aa5212c536e389bd55672865a215ce4b2:
Quality 51998973206 attempts 1 and 2, jobs 160774451620 and 160777185342.
Both passed 155 Jest suites / 1517 tests, payment and payroll settlement;
both crashed at generation first-client-connect-start (native 139).
The second used Node 22.23.5, OpenSSL 3.5.9, NAPI 10, Prisma 5.22.0.
The independent six-trial native run 52000084794 passed every trial
and did not reproduce a signal. No production impact or root cause established.

This experiment reproduces the complete preceding test sequence in each
of three independent hosted jobs, then exercises unchanged generation
with normal environment, minimal environment, or minimal plus GDB.
All three arms must succeed; prefix failure is evidence, not skipped
success. Same lockfile and Node version; record native/image fingerprints
without dumping process environment. Verify financial files and CI match
the failed revision. Separate runners and diagnostic instrumentation can
confound comparison: a difference is a hypothesis, not proof of cause.
No core dumps, no retries, no engine change, no production grants or data.
Do not replace mandatory CI. Keep #707 open until a permanent verified fix.
