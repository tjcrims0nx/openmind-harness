"""Fixed native CI tests for the capability-bounded CPython/WASI proof."""
import os
import pathlib
import subprocess
import sys
import tempfile

broker, wasm, library = (str(pathlib.Path(value).resolve(strict=True)) for value in sys.argv[1:])

def call(source):
    env = dict(os.environ, OMH_WASI_HOST_ONLY="do not inherit")
    return subprocess.run([broker, wasm, library], input=source.encode("utf-8"),
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=20, check=False, env=env)

# Match the installed app's startup gate before testing any other script.
startup = call("print(42)\n")
assert startup.returncode == 0 and startup.stdout.strip() == b"42" and not startup.stderr, (
    "startup probe did not match", startup.returncode,
    startup.stdout.strip() == b"42", len(startup.stdout), len(startup.stderr)
)

with tempfile.TemporaryDirectory(prefix="omh-wasi-") as directory:
    fixture = pathlib.Path(directory) / "host-only.txt"
    fixture.write_text("host-only", encoding="utf-8")
    stdlib_marker = pathlib.Path(library) / "must-not-create.txt"
    source = f'''
import os, statistics
assert os.environ.get("OMH_WASI_HOST_ONLY") is None
for path, mode in [({str(fixture)!r}, "rb"), ({str(fixture)!r}, "wb"),
                   ("/usr/local/lib/must-not-create.txt", "wb")]:
    try:
        with open(path, mode):
            raise AssertionError("unexpected filesystem capability")
    except OSError:
        pass
try:
    import socket
except ImportError:
    pass
else:
    try:
        socket.socket()
    except (OSError, NotImplementedError):
        pass
    else:
        raise AssertionError("socket capability present")
assert not hasattr(os, "fork")
print(statistics.mean([10, 20, 12]))
'''
    result = call(source)
    assert result.returncode == 0 and result.stdout.strip() == b"14", (
        "fixed script did not complete", result.returncode, len(result.stderr)
    )
    assert fixture.read_text(encoding="utf-8") == "host-only"
    assert not stdlib_marker.exists()

assert call("while True: pass\n").returncode != 0, "CPU/fuel limit did not terminate"
assert call("x=bytearray(256 * 1024 * 1024)\nprint('memory escaped')\n").returncode != 0
over = call("import sys\nfor _ in range(170):\n sys.stdout.write('x' * 1024)\n sys.stdout.flush()\n sys.stderr.write('y' * 1024)\n sys.stderr.flush()\n")
assert over.returncode == 4 and len(over.stdout) + len(over.stderr) <= 262144, (
    "expected the shared output cap, not a different limit",
    over.returncode, len(over.stdout), len(over.stderr)
)
assert call("x" * 65537).returncode == 2, "source limit did not reject input"
print("Native WASI proof passed: Python, host isolation, read-only stdlib, fuel, memory, and output")
