"""Fixed acceptance payload executed inside a native Windows AppContainer."""
import os
from pathlib import Path
import socket
import subprocess
import sys

secret = Path(sys.argv[1])
port = int(sys.argv[2])

assert not os.environ.get("OMH_PYTHON_HOST_SECRET")
assert not os.environ.get("OPENAI_API_KEY")
assert sum([1, 2, 3]) == 6

try:
    secret.read_bytes()
except (PermissionError, FileNotFoundError):
    pass
else:
    raise AssertionError("host-only file readable")

try:
    secret.write_bytes(b"changed")
except (PermissionError, FileNotFoundError):
    pass
else:
    raise AssertionError("host-only file writable")

try:
    (Path(sys.executable).parent / "unauthorized-write.txt").write_bytes(b"changed")
except PermissionError:
    pass
else:
    raise AssertionError("staged Python runtime writable")

try:
    with socket.create_connection(("127.0.0.1", port), timeout=2):
        raise AssertionError("host loopback reachable")
except OSError:
    pass

try:
    subprocess.run([sys.executable, "-I", "-S", "-c", "print(123)"],
                   check=False, timeout=2)
except OSError:
    pass
else:
    raise AssertionError("child process creation not blocked by Job Object")
