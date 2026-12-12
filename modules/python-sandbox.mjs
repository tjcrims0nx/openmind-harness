// Internal execution backend. The desktop broker owns approval, audit and
// cross-run admission; this module enforces the per-run Linux OS boundary.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { endianness, tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_SOURCE_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const WALL_MS = 10_000;

// Fixed trusted system executables; never search a renderer-controlled PATH.
// Target: merged-/usr Linux distributions (including Ubuntu).
const BWRAP = '/usr/bin/bwrap';
const PRLIMIT = '/usr/bin/prlimit';

// Linux UAPI: AUDIT_ARCH_* and __NR_* for each supported native 64-bit ABI.
// If another architecture is added, it must independently pass native tests.
const ARCH_FILTERS = Object.freeze({
  x64: Object.freeze({ auditArch: 0xc000003e, denied: [56, 57, 58, 272, 308, 425, 426, 427, 435] }),
  arm64: Object.freeze({ auditArch: 0xc00000b7, denied: [97, 220, 268, 425, 426, 427, 435] })
});
const KILL_PROCESS = 0x80000000;
const DENY_EPERM = 0x00050001;
const ALLOW = 0x7fff0000;

function buildSingleProcessFilter() {
  const abi = ARCH_FILTERS[process.arch];
  if (process.platform !== 'linux' || !abi || endianness() !== 'LE') {
    throw new Error('Python sandbox unavailable on this platform');
  }
  // Classic BPF sock_filter: code (u16), jt (u8), jf (u8), k (u32).
  // seccomp_data offsets: nr=0, arch=4. A matching architecture skips KILL.
  const insns = [
    [0x20, 0, 0, 4],
    [0x15, 1, 0, abi.auditArch],
    [0x06, 0, 0, KILL_PROCESS],
    [0x20, 0, 0, 0]
  ];
  if (process.arch === 'x64') {
    // x32 uses the x64 audit architecture. Deny its tagged calls and the
    // historical pre-Linux-5.4 untagged x32 syscall numbering window.
    insns.push(
      [0x35, 0, 1, 0x40000000], [0x06, 0, 0, DENY_EPERM],
      [0x35, 0, 2, 512], [0x35, 1, 0, 548], [0x06, 0, 0, DENY_EPERM]
    );
  }
  // Deny every native process/thread creator, namespace change and io_uring.
  // With one process, per-process address-space and CPU rlimits cover the run,
  // rather than allowing a new budget for each fork, thread, or subprocess.
  for (const syscall of abi.denied) {
    insns.push([0x15, 0, 1, syscall], [0x06, 0, 0, DENY_EPERM]);
  }
  insns.push([0x06, 0, 0, ALLOW]);
  const bytes = Buffer.alloc(insns.length * 8);
  for (const [index, [code, yes, no, value]] of insns.entries()) {
    const offset = index * 8;
    bytes.writeUInt16LE(code, offset);
    bytes[offset + 2] = yes;
    bytes[offset + 3] = no;
    bytes.writeUInt32LE(value, offset + 4);
  }
  return bytes;
}

function openSeccompPolicy() {
  const bytes = buildSingleProcessFilter();
  const dir = mkdtempSync(join(tmpdir(), 'omh-python-policy-'));
  let fd;
  try {
    const path = join(dir, 'policy');
    writeFileSync(path, bytes, { flag: 'wx', mode: 0o400 });
    fd = openSync(path, 'r');
    // Unlink before launching: the only input is a read-only descriptor.
    rmSync(dir, { recursive: true });
    return fd;
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

const args = Object.freeze([
    '--as=536870912:536870912', '--cpu=5:5',
    '--fsize=1048576:1048576', '--nofile=64:64', '--core=0:0',
    '--', BWRAP,
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session',
    '--clearenv', '--setenv', 'PATH', '/usr/bin',
    '--setenv', 'HOME', '/nonexistent', '--setenv', 'LANG', 'C.UTF-8',
    '--ro-bind', '/usr', '/usr',
    '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib64', '/lib64',
    '--dev', '/dev', '--proc', '/proc',
    '--size', '16777216', '--tmpfs', '/tmp',
    '--remount-ro', '/', '--chdir', '/tmp', '--seccomp', '3',
    '--', '/usr/bin/python3', '-I', '-S', '-B', '-'
]);

// Fixed benign startup probe for CI; never accepts user code or documents.
export function verifyPythonSandboxStartup() {
  if (process.platform !== 'linux') throw new Error('Linux required');
  const policy = openSeccompPolicy();
  let result;
  try {
    result = spawnSync(PRLIMIT, args, {
      cwd: '/', env: { PATH: '/usr/bin', LANG: 'C.UTF-8' },
      input: 'import errno, os\ntry:\n os.fork()\nexcept OSError as e:\n assert e.errno == errno.EPERM\nelse:\n raise AssertionError("process creation unexpectedly allowed")\nprint(6)\n',
      encoding: 'utf8', timeout: 5000, maxBuffer: 8192, shell: false,
      stdio: ['pipe', 'pipe', 'pipe', policy]
    });
  } finally {
    closeSync(policy);
  }
  if (result.error || result.status !== 0 || result.stdout.trim() !== '6') {
    throw new Error('Fixed sandbox startup probe failed: ' +
      (result.error?.code || result.status || result.signal || 'unexpected output') +
      '; stderr: ' + (result.stderr || '').slice(0, 2048));
  }
}

export async function executeIsolatedPython(source, { signal } = {}) {
  if (process.platform !== 'linux') {
    throw new Error('Python sandbox unavailable on this platform');
  }
  if (typeof source !== 'string' || Buffer.byteLength(source) > MAX_SOURCE_BYTES) {
    throw new TypeError('Python source must be a string of at most 64 KiB');
  }
  if (signal?.aborted) throw new Error('Python execution cancelled');

  // Reject older Bubblewrap builds rather than dropping required protections.
  const probe = spawnSync(BWRAP, ['--help'], {
    env: { PATH: '/usr/bin', LANG: 'C.UTF-8' },
    encoding: 'utf8', timeout: 2000, maxBuffer: 65536
  });
  const help = (probe.stdout || '') + (probe.stderr || '');
  if (probe.error || probe.status !== 0 ||
      !/(?:^|\s)--disable-userns(?:\s|$)/m.test(help) ||
      !/(?:^|\s)--size(?:\s|$)/m.test(help) ||
      !/(?:^|\s)--seccomp(?:\s|$)/m.test(help)) {
    throw new Error('Python sandbox unavailable: Bubblewrap lacks required isolation options');
  }

  // No host home, workspace, credentials, environment or network namespace.
  // Only the trusted system runtime is mounted, read-only. No host output
  // directory is writable. Results are bounded text, not filesystem paths.

  return new Promise((resolve, reject) => {
    let child, policy;
    try {
      policy = openSeccompPolicy();
      child = spawn(PRLIMIT, args, {
        cwd: '/', env: { PATH: '/usr/bin', LANG: 'C.UTF-8' },
        shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe', policy]
      });
    } catch {
      reject(new Error('Python sandbox could not start'));
      return;
    } finally {
      if (policy !== undefined) closeSync(policy);
    }
    let failure = null;
    let bytes = 0;
    const stdout = [];
    const stderr = [];
    const stop = (reason) => {
      if (failure) return;
      failure = new Error(reason);
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {
          try { child.kill('SIGKILL'); } catch { /* already exited */ }
        }
      }
    };
    const abort = () => stop('Python execution cancelled');
    const timer = setTimeout(() => stop('Python execution deadline exceeded'), WALL_MS);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const collect = (chunks, chunk) => {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) {
        stop('Python output limit exceeded');
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on('data', chunk => collect(stdout, chunk));
    child.stderr.on('data', chunk => collect(stderr, chunk));
    child.stdin.on('error', () => { /* early exit handled by close */ });
    child.on('error', () => stop('Python sandbox could not start'));
    child.once('close', (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      if (code !== 0 || exitSignal) {
        return reject(new Error('Isolated Python execution failed (exit ' + String(code) + ', signal ' + String(exitSignal) + ')'));
      }
      resolve({ stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8') });
    });
    child.stdin.end(source);
  });
}
