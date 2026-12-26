# OPS-002 bounded native signal characterization

Independent diagnostic branch, not a production fix or required-gate
replacement. Prior library/binary comparisons did not reproduce the
intermittent exit 139. Run the unchanged payment evidence, payroll
settlement and payroll generation fixtures in a disposable hosted job,
once normally and once under GDB, same Node 22.23.5 and lockfile, same
locally resolved PostgreSQL image, minimal inherited environment.

GDB observes SIGSEGV, prints up to 16 sanitized module/symbol names without
arguments, locals, raw memory or core, then passes the signal to the
inferior. Record actual exit status for every trial. A signal alone may be
handled normally by the runtime; correlate signal and terminal exit.
A traced successful run does not prove absence of a native failure;
debugger overhead changes timing. No uploads of native memory, no
production environment, no engine switch, no automated test retry.
Any nonzero trial fails the diagnostic job. This experiment does not
replicate the entire preceding CI sequence and cannot replace full CI.
If no failure reproduces, OPS-002 stays open. If a failure reproduces,
compare sanitized frame names and runtime/image provenance before proposing
a minimal corrective change. No production schema/data or deployment.
