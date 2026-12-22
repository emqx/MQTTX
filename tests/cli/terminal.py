"""Relay an interactive CLI session and return its exit status."""

import os
import pty
import sys


def read_master(fd):
    data = os.read(fd, 1024)
    if not data:
        # macOS returns an empty read when the slave closes. Python 3.9's
        # pty.spawn keeps waiting for stdin in that case, but stops on OSError.
        raise OSError("PTY closed")
    return data


status = pty.spawn(sys.argv[1:], master_read=read_master)
sys.exit(os.waitstatus_to_exitcode(status))
