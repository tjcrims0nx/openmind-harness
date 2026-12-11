import {randomUUID} from 'node:crypto';

export const recordKinds = Object.freeze([
  'chat', 'task', 'workflow', 'schedule', 'skill', 'memory', 'log', 'settings', 'mcp',
]);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fields = 'id, kind, payload, version, updated_at';

function requireId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new TypeError('Invalid identifier');
  return value;
}
function requireKind(value) {
  if (!recordKinds.includes(value)) throw new TypeError('Invalid record kind');
  return value;
}
function encodePayload(value) {
  const proto = value && typeof value === 'object' && Object.getPrototypeOf(value);
  if (!value || typeof value !== 'object' || (proto !== Object.prototype && proto !== null)) {
    throw new TypeError('Expected a plain record object');
  }
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > 24000) throw new RangeError('Record is too large');
  return data;
}
function requireVersion(value) {
  if (!Number.isInteger(value) || value < 1 || value >= 2147483647) {
    throw new RangeError('Invalid record version');
  }
  return value;
}

// Driver contract: transaction(callback) leases a single DB connection and
// commits on success or rolls back on rejection. Never export it to clients.
export function createWorkspaceStore(db) {
  async function scoped(accountId, fn) {
    requireId(accountId);
    return db.transaction(async tx => {
      const result = await tx.query(`
        SELECT r.rolsuper OR r.rolbypassrls
               OR pg_has_role(current_user, c.relowner, 'MEMBER')
               OR NOT (c.relrowsecurity AND c.relforcerowsecurity) AS unsafe
        FROM pg_catalog.pg_roles r
        JOIN pg_catalog.pg_class c ON c.oid = 'omh_hosted.records'::regclass
        WHERE r.rolname = current_user
      `);
      if (result.rows[0]?.unsafe !== false) throw new Error('Unsafe workspace database role');
      await tx.query("SELECT set_config('omh.account_id', $1, true)", [accountId]);
      return fn(tx);
    });
  }
  // accountId must come from verified, server-side auth, never a request field.
  return Object.freeze({
    list(accountId, kind, limit = 50) {
      requireKind(kind);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid limit');
      return scoped(accountId, async tx => (await tx.query(`
        SELECT ${fields} FROM omh_hosted.records
        WHERE account_id=$1 AND kind=$2 ORDER BY updated_at DESC, id DESC LIMIT $3
      `, [accountId, kind, limit])).rows);
    },
    read(accountId, kind, id) {
      requireKind(kind); requireId(id);
      return scoped(accountId, async tx => (await tx.query(`
        SELECT ${fields} FROM omh_hosted.records WHERE account_id=$1 AND kind=$2 AND id=$3
      `, [accountId, kind, id])).rows[0] ?? null);
    },
    create(accountId, kind, payload) {
      requireKind(kind);
      const data = encodePayload(payload);
      return scoped(accountId, async tx => (await tx.query(`
        INSERT INTO omh_hosted.records (account_id, kind, id, payload)
        VALUES ($1,$2,$3,$4::jsonb) RETURNING ${fields}
      `, [accountId, kind, randomUUID(), data])).rows[0]);
    },
    update(accountId, kind, id, version, payload) {
      requireKind(kind); requireId(id); requireVersion(version);
      const data = encodePayload(payload);
      return scoped(accountId, async tx => (await tx.query(`
        UPDATE omh_hosted.records
        SET payload=$5::jsonb, version=version+1, updated_at=clock_timestamp()
        WHERE account_id=$1 AND kind=$2 AND id=$3 AND version=$4 RETURNING ${fields}
      `, [accountId, kind, id, version, data])).rows[0] ?? null);
    },
    async remove(accountId, kind, id, version) {
      requireKind(kind); requireId(id); requireVersion(version);
      return scoped(accountId, async tx => (await tx.query(`
        DELETE FROM omh_hosted.records
        WHERE account_id=$1 AND kind=$2 AND id=$3 AND version=$4 RETURNING id
      `, [accountId, kind, id, version])).rows.length === 1);
    },
  });
}
