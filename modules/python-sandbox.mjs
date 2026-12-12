// First-stage internal execution backend. Do not expose through IPC until
// approval, audit, aggregate resource controls and installed acceptance land.
import { spawn, spawnSync } from 'node:child_process';

const MAX_SOURCE_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const WALL_MS = 10_000;

// Fixed trusted system executables; never search a renderer-controlled PATH.
// Target: merged-/usr Linux distributions (including Ubuntu).
const BWRAP = '/usr/bin/bwrap';
const PRLIMIT = '/usr/bin/prlimit';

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
    '--remount-ro', '/', '--chdir', '/tmp',
    '--', '/usr/bin/python3', '-I', '-S', '-B', '-'
]);

// Fixed benign startup probe for CI; never accepts user code or documents.
export function verifyPythonSandboxStartup() {
  if (process.platform !== 'linux') throw new Error('Linux required');
  const result = spawnSync(PRLIMIT, args, {
    cwd: '/', env: { PATH: '/usr/bin', LANG: 'C.UTF-8' },
    input: 'print(6)\n', encoding: 'utf8', timeout: 5000, maxBuffer: 8192,
    shell: false
  });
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
      !/(?:^|\s)--size(?:\s|$)/m.test(help)) {
    throw new Error('Python sandbox unavailable: Bubblewrap lacks required isolation options');
  }

  // No host home, workspace, credentials, environment or network namespace.
  // Only the trusted system runtime is mounted, read-only. No host output
  // directory is writable. Results are bounded text, not filesystem paths.


  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(PRLIMIT, args, {
        cwd: '/', env: { PATH: '/usr/bin', LANG: 'C.UTF-8' },
        shell: false, detached: true, stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch {
      reject(new Error('Python sandbox could not start'));
      return;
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
