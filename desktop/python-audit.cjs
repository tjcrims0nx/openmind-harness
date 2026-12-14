'use strict';

const { createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const {
  constants, lstatSync, openSync, closeSync, fstatSync, readSync, writeFileSync,
  mkdirSync, fsyncSync, renameSync, unlinkSync
} = require('node:fs');
const { isAbsolute, join } = require('node:path');

const EVENTS = new Set(['approved', 'denied', 'started', 'completed', 'failed',
  'cancelled', 'timed-out', 'resource-limit']);
const PLATFORMS = new Set(['linux', 'win32']);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX = /^[a-f0-9]{64}$/;
const GENESIS = '0'.repeat(64);
const MAX_RECORDS = 4096;
const MAX_BYTES = 2 * 1024 * 1024;

function unavailable() {
  // Never expose native filesystem errors, which can contain profile paths.
  return new Error('Python audit unavailable or integrity check failed');
}

function fixedKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function eventData(value) {
  if (!fixedKeys(value, ['runId', 'platform', 'event']) ||
      typeof value.runId !== 'string' || !UUID.test(value.runId) ||
      !PLATFORMS.has(value.platform) || !EVENTS.has(value.event)) {
    throw new TypeError('Invalid Python audit event');
  }
  return { runId: value.runId, platform: value.platform, event: value.event };
}

function openPythonAudit({ directory, key, create = false } = {}) {
  if (typeof directory !== 'string' || !isAbsolute(directory) ||
      !Buffer.isBuffer(key) || key.length !== 32 || typeof create !== 'boolean') {
    throw new TypeError('Python audit requires an absolute directory and a 32-byte key');
  }
  // The caller stores this random key via OS-backed encryption, outside
  // sandbox mounts and untrusted renderer access. Never store it in the journal.
  const secret = Buffer.from(key);
  const path = join(directory, 'python-audit.json');
  const lockPath = join(directory, '.python-audit.lock');
  const protectedMode = info => process.platform === 'win32' ||
    ((info.mode & 0o077) === 0 && info.uid === process.getuid());
  const mac = (domain, body) => createHmac('sha256', secret)
    .update('omh-python-audit:v1:' + domain + ':')
    .update(JSON.stringify(body))
    .digest('hex');
  function authentic(expected, actual) {
    return typeof actual === 'string' && HEX.test(actual) &&
      timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
  }
  function privateDirectory() {
    const info = lstatSync(directory);
    if (!info.isDirectory() || !protectedMode(info)) throw unavailable();
  }
  function locked(work) {
    try {
      privateDirectory();
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        return work();
      } finally {
        try { closeSync(fd); } finally { unlinkSync(lockPath); }
      }
    } catch {
      throw unavailable();
    }
  }
  function read() {
    const before = lstatSync(path);
    if (!before.isFile() || before.nlink !== 1 || !protectedMode(before) ||
        !before.size || before.size > MAX_BYTES) throw unavailable();
    const fd = openSync(path, constants.O_RDONLY |
      (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      const current = fstatSync(fd);
      if (!current.isFile() || current.nlink !== 1 || !protectedMode(current) ||
          current.dev !== before.dev || current.ino !== before.ino ||
          current.size !== before.size) throw unavailable();
      const data = Buffer.alloc(current.size);
      for (let offset = 0; offset < data.length;) {
        const copied = readSync(fd, data, offset, data.length - offset, offset);
        if (!copied) throw unavailable();
        offset += copied;
      }
      if (fstatSync(fd).size !== current.size) throw unavailable();
      const raw = data.toString('utf8');
      const payload = JSON.parse(raw);
      if (!fixedKeys(payload, ['version', 'records', 'head']) || payload.version !== 1 ||
          !Array.isArray(payload.records) || payload.records.length > MAX_RECORDS) throw unavailable();
      let previous = GENESIS;
      const records = [];
      for (const record of payload.records) {
        if (!fixedKeys(record, ['sequence', 'previous', 'at', 'runId', 'platform', 'event', 'tag']) ||
            typeof record.at !== 'string' || new Date(record.at).toISOString() !== record.at) throw unavailable();
        const info = eventData({ runId: record.runId, platform: record.platform, event: record.event });
        const body = { sequence: records.length + 1, previous, at: record.at, ...info };
        const tag = mac('event', body);
        if (!authentic(tag, record.tag) || record.sequence !== body.sequence || record.previous !== previous) {
          throw unavailable();
        }
        records.push({ ...body, tag });
        previous = tag;
      }
      // Different MAC domain means a valid final record cannot be reused as
      // an authentic head after truncating the ledger.
      const head = mac('head', { count: records.length, previous });
      if (!authentic(head, payload.head) || raw !== JSON.stringify({ version: 1, records, head }) + '\n') {
        throw unavailable();
      }
      return { records, previous, head };
    } finally {
      closeSync(fd);
    }
  }
  function write(records, previous) {
    const head = mac('head', { count: records.length, previous });
    const raw = JSON.stringify({ version: 1, records, head }) + '\n';
    if (Buffer.byteLength(raw) > MAX_BYTES) throw unavailable();
    const staging = join(directory, '.python-audit-' + randomUUID() + '.tmp');
    let fd, created = false;
    try {
      fd = openSync(staging, 'wx', 0o600);
      created = true;
      writeFileSync(fd, raw);
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(staging, path);
      created = false;
      // Windows Node cannot open a directory for FlushFileBuffers. The
      // replacement file itself was flushed before the atomic rename.
      if (process.platform !== 'win32') {
        const dir = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
        try { fsyncSync(dir); } finally { closeSync(dir); }
      }
    } finally {
      if (fd !== undefined) try { closeSync(fd); } catch {}
      if (created) try { unlinkSync(staging); } catch {}
    }
    return { count: records.length, head };
  }

  if (create) {
    try { mkdirSync(directory, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw unavailable(); }
    locked(() => {
      try { lstatSync(path); } catch (error) {
        if (error.code === 'ENOENT') { write([], GENESIS); return; }
        throw error;
      }
      throw unavailable();
    });
  } else {
    locked(read);
  }
  return Object.freeze({
    verify() {
      return locked(() => {
        const state = read();
        return { count: state.records.length, head: state.head };
      });
    },
    append(input) {
      const info = eventData(input);
      return locked(() => {
        const { records, previous } = read();
        if (records.length >= MAX_RECORDS) throw unavailable();
        const body = { sequence: records.length + 1, previous, at: new Date().toISOString(), ...info };
        const tag = mac('event', body);
        records.push({ ...body, tag });
        return write(records, tag);
      });
    }
  });
}

module.exports = { openPythonAudit };
