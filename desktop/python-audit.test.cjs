'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { openPythonAudit } = require('./python-audit.cjs');

const ERR = /Python audit unavailable or integrity check failed/;
const fixture = t => {
  const directory = mkdtempSync(join(tmpdir(), 'omh-python-audit-'));
  const key = randomBytes(32);
  const path = join(directory, 'python-audit.json');
  const args = { directory, key };
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const audit = openPythonAudit({ ...args, create: true });
  return { args, audit, directory, path };
};
const input = (event, runId = randomUUID()) => ({ runId, platform: 'linux', event });

test('authenticated Python events are allowlisted, ordered and durable across reopen', t => {
  const { args, audit, path } = fixture(t);
  const runId = randomUUID();
  assert.equal(audit.verify().count, 0);
  assert.equal(audit.append(input('approved', runId)).count, 1);
  assert.equal(audit.append(input('started', runId)).count, 2);
  const final = audit.append(input('completed', runId));
  assert.equal(final.count, 3);
  assert.match(final.head, /^[a-f0-9]{64}$/);
  assert.deepEqual(openPythonAudit(args).verify(), final);
  const raw = readFileSync(path, 'utf8');
  assert.equal(raw.includes(args.key.toString('hex')), false);
  const { records } = JSON.parse(raw);
  assert.equal(records[1].previous, records[0].tag);
  assert.equal(records[2].previous, records[1].tag);
  assert.deepEqual(records.map(({ sequence, event }) => [sequence, event]),
    [[1, 'approved'], [2, 'started'], [3, 'completed']]);
  for (const record of records) {
    assert.deepEqual(Object.keys(record), ['sequence', 'previous', 'at', 'runId', 'platform', 'event', 'tag']);
  }
});

test('arbitrary content never enters the audit payload', t => {
  const { audit, path } = fixture(t);
  const before = readFileSync(path, 'utf8');
  for (const field of ['source', 'stdout', 'stderr', 'path', 'credential', 'transcript']) {
    assert.throws(() => audit.append({ ...input('started'), [field]: 'raw content' }), /Invalid Python audit event/);
  }
  assert.throws(() => audit.append(input('secret echoed from provider')), /Invalid Python audit event/);
  assert.throws(() => audit.append(input('started', 'file:///profile')), /Invalid Python audit event/);
  assert.throws(() => audit.append({ ...input('started'), platform: 'credential' }), /Invalid Python audit event/);
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('edited, reordered and end-truncated ledgers block verification and append', t => {
  const { args, audit, path } = fixture(t);
  audit.append(input('started'));
  audit.append(input('completed'));
  const original = readFileSync(path, 'utf8');
  for (const alter of [
    data => { data.records[0].event = 'denied'; },
    data => { data.records.reverse(); },
    data => { data.records.pop(); },
    data => { data.records.pop(); data.head = data.records.at(-1).tag; },
    data => { data.records[0].stdout = 'unexpected'; },
    data => { data.records[1].tag = data.records[0].tag; }
  ]) {
    const tampered = JSON.parse(original);
    alter(tampered);
    const raw = JSON.stringify(tampered) + '\n';
    writeFileSync(path, raw);
    assert.throws(() => audit.verify(), ERR);
    assert.throws(() => audit.append(input('started')), ERR);
    assert.throws(() => openPythonAudit(args), ERR);
    assert.equal(readFileSync(path, 'utf8'), raw);
  }
  writeFileSync(path, original);
  assert.equal(audit.verify().count, 2);
  assert.throws(() => openPythonAudit({ ...args, key: randomBytes(32) }), ERR);
});

test('missing journals, wrong keys, duplicate creation and writer lock fail closed', t => {
  const { args, audit, directory, path } = fixture(t);
  assert.throws(() => openPythonAudit({ ...args, create: true }), ERR);
  const lock = join(directory, '.python-audit.lock');
  writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
  assert.throws(() => audit.verify(), ERR);
  assert.throws(() => audit.append(input('started')), ERR);
  unlinkSync(lock);
  const alias = join(directory, 'alias.json');
  linkSync(path, alias);
  assert.throws(() => audit.verify(), ERR);
  unlinkSync(alias);
  unlinkSync(path);
  assert.throws(() => openPythonAudit(args), ERR);
  assert.throws(() => audit.append(input('started')), ERR);
});

test('permissive audit directory and file modes are rejected on POSIX', {
  skip: process.platform === 'win32' ? 'NTFS does not expose POSIX permission bits' : false
}, t => {
  const { audit, directory, path } = fixture(t);
  chmodSync(path, 0o644);
  assert.throws(() => audit.verify(), ERR);
  chmodSync(path, 0o600);
  chmodSync(directory, 0o755);
  assert.throws(() => audit.verify(), ERR);
  chmodSync(directory, 0o700);
  assert.equal(audit.verify().count, 0);
});
