# Synthetic fixture only. No core, arguments, locals, registers or memory dump.
set pagination off
set confirm off
set print frame-arguments none
set print entry-values no
set debuginfod enabled off
set disable-randomization off
set follow-fork-mode parent
set detach-on-fork on
catch signal SIGSEGV
commands
  silent
  python
import gdb
import os
try:
    frame = gdb.newest_frame()
    depth = 0
    gdb.write("TAD_OPS002_NATIVE_SIGNAL SIGSEGV\n")
    while frame is not None and depth < 16:
        pc = frame.pc()
        module = gdb.solib_name(pc)
        if module is None:
            module = gdb.current_progspace().filename
        # Do not print arguments, locals, source paths, or raw memory.
        name = frame.name() or "<unknown>"
        name = "".join(c if c.isascii() and (c.isalnum() or c in "_:.<>-") else "_" for c in name)[:160]
        module = os.path.basename(module or "unknown")
        module = "".join(c if c.isascii() and (c.isalnum() or c in "_.-") else "_" for c in module)[:160]
        gdb.write("TAD_OPS002_NATIVE_FRAME %d %s %s\n" % (depth, module, name))
        frame = frame.older()
        depth += 1
except Exception:
    gdb.write("TAD_OPS002_NATIVE_TRACE_UNAVAILABLE\n")
  end
  continue
end
run
