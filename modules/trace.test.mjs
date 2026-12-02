import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {redact, errorDiagnostic, TraceBuffer} from './trace.mjs';
test('disabled by default',()=>assert.equal(new TraceBuffer().record('turn.started',{}),null));
test('secret key and nested data redaction',()=>assert.deepEqual(redact({apiKey:'xyz',nested:{authorization:'Bearer xyz',note:'ok'}}),{apiKey:'[REDACTED]',nested:{authorization:'[REDACTED]',note:'ok'}}));
test('inline bearer and token redaction',()=>assert.equal(redact('Bearer abcdef123 sk-123456789'), '[REDACTED] [REDACTED]'));
test('bounded retention',()=>{const t=new TraceBuffer({enabled:true,capacity:2});t.record('turn.started',{n:1});t.record('turn.started',{n:2});t.record('turn.started',{n:3});assert.deepEqual(t.list().map(e=>e.data.n),[2,3]);});
test('invalid events rejected',()=>assert.throws(()=>new TraceBuffer({enabled:true}).record('secret.leak')));
test('export and clear',()=>{const t=new TraceBuffer({enabled:true});t.record('tool.denied',{reason:'permission'});assert.equal(JSON.parse(t.exportJSON()).events.length,1);t.clear();assert.equal(t.list().length,0)});
test('export is detached from callers',()=>{const t=new TraceBuffer({enabled:true});t.record('turn.started',{a:{b:1}});const x=t.list();x[0].data.a.b=99;assert.equal(t.list()[0].data.a.b,1)});
test('absolute paths with spaces in a directory are stripped to the basename',()=>{
 assert.equal(redact('open /tmp/my dir/file.txt failed'), 'open file.txt failed');
 assert.ok(!redact('open /tmp/my dir/file.txt failed').includes('my dir'));
 assert.ok(!redact('open /tmp/my dir/file.txt failed').includes('/tmp'));
});
test('absolute paths with spaces in the filename keep only the filename',()=>{
 assert.equal(redact('open /tmp/my dir/secret file.txt failed'), 'open secret file.txt failed');
 assert.ok(!redact('open /tmp/my dir/secret file.txt failed').includes('my dir'));
});
test('https urls are preserved by redaction',()=>{
 assert.equal(redact('failed to reach https://api.example.com/v1/chat'), 'failed to reach https://api.example.com/v1/chat');
 assert.equal(redact('GET https://example.com/a/b?x=1'), 'GET https://example.com/a/b?x=1');
});
test('windows paths with spaces are stripped to the basename',()=>{
 assert.equal(redact('open C:\\Users\\Test User\\My Documents\\file.txt failed'), 'open file.txt failed');
 assert.ok(!redact('open C:\\Users\\Test User\\My Documents\\file.txt failed').includes('Test User'));
});

test('non-ASCII directory names are stripped to the basename',()=>{
 const out = redact('open /home/José/private/config.json failed');
 assert.equal(out, 'open config.json failed');
 assert.ok(!out.includes('José'));
 assert.ok(!out.includes('private'));
 assert.ok(!out.includes('/home'));
});
test('windows UNC paths are stripped to the basename',()=>{
 const out = redact('open \\\\fileserver\\team\\private\\config.json failed');
 assert.equal(out, 'open config.json failed');
 assert.ok(!out.includes('fileserver'));
 assert.ok(!out.includes('team'));
 assert.ok(!out.includes('private'));
});

test('decomposed non-ASCII directory names are stripped to the basename',()=>{
 const input = 'open /home/José/private/config.json failed'.normalize('NFD');
 const out = redact(input);
 assert.equal(out, 'open config.json failed');
 assert.ok(!out.includes('Jose'));
 assert.ok(!out.includes('private'));
 assert.ok(!out.includes('/home'));
 assert.ok(!out.includes('́'));
});
test('email-style directory names are stripped to the basename',()=>{
 const out = redact('open /Users/name@example.com/private/config.json failed');
 assert.equal(out, 'open config.json failed');
 assert.ok(!out.includes('name@example.com'));
 assert.ok(!out.includes('private'));
 assert.ok(!out.includes('/Users'));
});

test('errorDiagnostic names only the basename for a filesystem error',()=>{
 const error = new Error("ENOENT: no such file or directory, open '/home/José/private/config.json'");
 error.code = 'ENOENT'; error.syscall = 'open'; error.path = '/home/José/private/config.json';
 assert.equal(errorDiagnostic(error), 'ENOENT: open config.json');
 assert.ok(!errorDiagnostic(error).includes('José'));
 assert.ok(!errorDiagnostic(error).includes('private'));
});
test('errorDiagnostic handles a decomposed path and an email-style path',()=>{
 const nfd = new Error('read failed'); nfd.code='EACCES'; nfd.syscall='read'; nfd.path='/home/José/private/config.json'.normalize('NFD');
 assert.equal(errorDiagnostic(nfd), 'EACCES: read config.json');
 assert.ok(!errorDiagnostic(nfd).includes('\u0301'));
 const email = new Error('read failed'); email.code='EACCES'; email.syscall='read'; email.path='/Users/name@example.com/private/config.json';
 assert.equal(errorDiagnostic(email), 'EACCES: read config.json');
 assert.ok(!errorDiagnostic(email).includes('name@example.com'));
});
test('errorDiagnostic falls back to redaction for errors without a path',()=>{
 const error = new Error('cannot start: open /tmp/secret/config.json failed');
 assert.ok(!errorDiagnostic(error).includes('/tmp/secret'));
 assert.ok(errorDiagnostic(error).includes('config.json'));
});

test('errorDiagnostic redacts a token-like basename from a real filesystem error',()=>{
  // A real missing-file failure whose name looks like a credential: the
  // structured formatter must keep the code and syscall but mask the
  // token in the basename.
  let tokenError;
  try { readFileSync('sk-synthetic12345'); } catch (error) { tokenError = error; }
  assert.ok(tokenError, 'expected readFileSync to fail');
  assert.equal(tokenError.code, 'ENOENT');
  assert.equal(tokenError.syscall, 'open');
  assert.equal(tokenError.path, 'sk-synthetic12345');
  assert.equal(errorDiagnostic(tokenError), 'ENOENT: open [REDACTED]');
  assert.ok(!errorDiagnostic(tokenError).includes('sk-synthetic12345'));
});
