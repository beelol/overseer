#!/usr/bin/env python3
"""Runs a command in a pseudo-terminal of a given size, types timed input, and prints everything
the command wrote. Exit code: the command's (1 on timeout).
Usage: pty_run.py ROWS COLS [SECONDS INPUT]... -- CMD [ARGS...]
Each INPUT is typed SECONDS after the previous one. Use SECONDS:TEXT to wait
for TEXT in the terminal output instead. PTY_READY_FILE and PTY_READY_TEXT
optionally signal that the terminal has emitted a specific readiness marker."""
import fcntl, os, pty, select, struct, sys, termios, time

rows, cols = int(sys.argv[1]), int(sys.argv[2])
sep = sys.argv.index("--")
pairs = sys.argv[3:sep]
steps = []
for i in range(0, len(pairs), 2):
    seconds, _, marker = pairs[i].partition(":")
    steps.append((float(seconds), marker.encode(), pairs[i + 1]))
ready_file = os.environ.get("PTY_READY_FILE")
ready_text = os.environ.get("PTY_READY_TEXT", "").encode()
cmd = sys.argv[sep + 1:]
delay = sum(d for d, _, _ in steps)
pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
out = bytearray()
start = time.monotonic()
step = 0
consumed = 0
due = start + (steps[0][0] if steps else 0)
status = None
while True:
    if step < len(steps):
        _, marker, keys = steps[step]
        matched = out.find(marker, consumed) if marker else -1
        if marker and matched < 0 and time.monotonic() >= due:
            os.kill(pid, 9)
            break
        if matched >= 0 or (not marker and time.monotonic() >= due):
            if matched >= 0:
                consumed = matched + len(marker)
            if keys:
                os.write(fd, keys.encode())
            step += 1
            if step < len(steps):
                due = time.monotonic() + steps[step][0]
    r, _, _ = select.select([fd], [], [], 0.05)
    if r:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        out += data
        if ready_file and ready_text and ready_text in out:
            with open(ready_file, "xb"):
                pass
            ready_file = None
    done, st = os.waitpid(pid, os.WNOHANG)
    if done:
        status = st
        try:
            while True:
                r, _, _ = select.select([fd], [], [], 0.1)
                if not r:
                    break
                data = os.read(fd, 65536)
                if not data:
                    break
                out += data
        except OSError:
            pass
        break
    if time.monotonic() - start > delay + 15:
        os.kill(pid, 9)
        break
if status is None:
    _, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8))
