import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createWorkspaceStore, recordKinds} from './workspace-store.mjs';

const migration = await readFile(new URL('./001-workspace.sql', import.meta.url), 'utf8');

test('hosted workspace boundaries in PostgreSQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(migration);
  await db.exec(`
    CREATE ROLE omh_web NOSUPERUSER NOBYPASSRLS;
    GRANT USAGE ON SCHEMA omh_hosted TO omh_web;
    GRANT SELECT, INSERT, UPDATE, DELETE ON omh_hosted.records TO omh_web;
  `);
  const alice = randomUUID(), bob = randomUUID();
  const store = createWorkspaceStore({
    transaction: fn => db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE omh_web');
      return fn(tx);
    }),
  });
  await t.test('privileged connections are rejected by the store', async () => {
    const unsafe = createWorkspaceStore(db);
    await assert.rejects(unsafe.list(alice, 'chat'), /Unsafe workspace database role/);
  });
  await t.test('anonymous transactions see no records and cannot insert', async () => {
    const item = await store.create(alice, 'chat', {title:'private conversation'});
    await db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE omh_web');
      assert.equal((await tx.query('SELECT * FROM omh_hosted.records')).rows.length, 0);
    });
    await assert.rejects(db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE omh_web');
      return tx.query("INSERT INTO omh_hosted.records (account_id,kind,id,payload) VALUES ($1,'chat',$2,'{}')",
        [alice,item.id]);
    }), /row-level security/);
  });
  await t.test('different accounts cannot list, read, update or delete each other’s records', async () => {
    for (const kind of recordKinds) {
      const first = await store.create(alice, kind, {label:'Alice',text: "Private: ' value"});
      const second = await store.create(bob, kind, {label:'Bob'});
      assert.deepEqual((await store.list(bob, kind)).map(r=>r.id), [second.id]);
      assert.equal(await store.read(bob, kind, first.id), null);
      assert.equal(await store.update(bob, kind, first.id, 1, {label:'Bob'}), null);
      assert.equal(await store.remove(bob, kind, first.id, 1), false);
      assert.deepEqual((await store.read(alice, kind, first.id)).payload, first.payload);
    }
  });
  await t.test('SQL itself filters cross-account rows and denies changing their owner', async () => {
    const first = await store.create(alice, 'task', {title:'private task'});
    const second = await store.create(bob, 'task', {title:'another task'});
    await assert.rejects(db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE omh_web');
      await tx.query("SELECT set_config('omh.account_id', $1, true)", [bob]);
      const seen = (await tx.query('SELECT id FROM omh_hosted.records WHERE id = ANY($1::uuid[])',
        [[first.id,second.id]])).rows;
      assert.deepEqual(seen, [{id:second.id}]);
      await tx.query('UPDATE omh_hosted.records SET account_id=$1 WHERE id=$2', [alice,second.id]);
    }), /row-level security/);
    await db.transaction(async tx => {
      await tx.exec('SET LOCAL ROLE omh_web');
      assert.deepEqual((await tx.query('SELECT id FROM omh_hosted.records')).rows, []);
    });
  });
  await t.test('same-account updates require the current version; deletion stays deleted', async () => {
    const record = await store.create(alice, 'memory', {text:'hello'});
    const updated = await store.update(alice, 'memory', record.id, 1, {text:'updated'});
    assert.equal(updated.version, 2);
    assert.equal(await store.update(alice, 'memory', record.id, 1, {text:'stale'}), null);
    assert.equal(await store.remove(alice, 'memory', record.id, 1), false);
    assert.equal(await store.remove(alice, 'memory', record.id, 2), true);
    assert.equal(await store.read(alice, 'memory', record.id), null);
  });
  await t.test('invalid or oversized records fail before storage', async () => {
    assert.throws(() => store.create(alice, 'unknown', {}), /Invalid record kind/);
    assert.throws(() => store.create(alice, 'chat', ['invalid']), /plain record/);
    assert.throws(() => store.create(alice, 'chat', {body:'X'.repeat(24001)}), /too large/);
    await assert.rejects(store.list('invalid', 'chat'), /Invalid identifier/);
    assert.throws(() => store.list(alice, 'chat', 101), /Invalid limit/);
  });
});
