import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { ObjectId } from 'mongodb';

/**
 * INTEGRATION KEYS FOR VELCARYN CONNECT.
 *
 * A hospital that keeps its books in VelBiz Cloud lets Velcaryn Connect post
 * its vouchers here with a key this company issues. The key is a capability:
 * whoever holds it can post vouchers into this company's books, so
 *
 *   - it is made from 32 random bytes and shown once, when created;
 *   - only its SHA-256 is stored (a stolen database does not yield a key),
 *     with its last four characters so a person can tell keys apart;
 *   - it is found by its hash under a unique index, and compared in constant
 *     time;
 *   - it can be revoked, and a revoked key stops working on its next use;
 *   - it does one thing: post vouchers, and say which company it belongs to.
 *
 * Collection `erp_integration_keys`: { tenantId, kind, keyHash, last4, label,
 * createdAt, createdBy, lastUsedAt, revokedAt, revokedBy }.
 */

export const KEY_PREFIX = 'vbz_cnx_';
const KIND = 'velcaryn_connect';
const LABEL_MAX = 60;
const MAX_ACTIVE = 5;

const hashOf = key => createHash('sha256').update(String(key)).digest('hex');
const clean = v => String(v ?? '').replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);

let indexReady = null;
export function ensureKeyIndexes(db) {
    if (!indexReady) {
        indexReady = Promise.all([
            db.collection('erp_integration_keys').createIndex({ keyHash: 1 }, { unique: true, name: 'integration_key_hash_unique' }),
            db.collection('erp_integration_keys').createIndex({ tenantId: 1, createdAt: -1 }, { name: 'integration_keys_tenant' }),
        ]).catch(err => {
            indexReady = null;
            throw err;
        });
    }
    return indexReady;
}

function view(k) {
    return {
        _id: String(k._id),
        label: k.label || 'Velcaryn Connect',
        last4: k.last4,
        createdAt: k.createdAt,
        createdBy: k.createdByName || null,
        lastUsedAt: k.lastUsedAt || null,
        revokedAt: k.revokedAt || null,
    };
}

export async function listConnectKeys(db, tenantId) {
    await ensureKeyIndexes(db);
    const rows = await db.collection('erp_integration_keys')
        .find({ tenantId, kind: KIND }, { projection: { keyHash: 0 } })
        .sort({ createdAt: -1 }).limit(50).toArray();
    return rows.map(view);
}

/** Makes a key. Returns { key, record }: the key itself is never available again. */
export async function createConnectKey(db, tenantId, { label, user }) {
    await ensureKeyIndexes(db);
    const keys = db.collection('erp_integration_keys');
    const active = await keys.countDocuments({ tenantId, kind: KIND, revokedAt: null });
    if (active >= MAX_ACTIVE) {
        const err = new Error(`This company already has ${MAX_ACTIVE} keys in use. Revoke one before making another.`);
        err.publicMessage = err.message;
        err.status = 409;
        throw err;
    }
    const key = `${KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    const now = new Date();
    const doc = {
        tenantId,
        kind: KIND,
        keyHash: hashOf(key),
        last4: key.slice(-4),
        label: clean(label) || 'Velcaryn Connect',
        createdAt: now,
        createdBy: user?.sub ? String(user.sub) : null,
        createdByName: clean(user?.name || user?.username) || null,
        lastUsedAt: null,
        revokedAt: null,
        updatedAt: now,
    };
    doc._id = (await keys.insertOne(doc)).insertedId;
    return { key, record: view(doc) };
}

export async function revokeConnectKey(db, tenantId, id, user) {
    if (!ObjectId.isValid(String(id || ''))) return false;
    const res = await db.collection('erp_integration_keys').updateOne(
        { _id: new ObjectId(String(id)), tenantId, kind: KIND, revokedAt: null },
        { $set: { revokedAt: new Date(), revokedBy: user?.sub ? String(user.sub) : null, updatedAt: new Date() } }
    );
    return res.modifiedCount === 1;
}

/**
 * The company a key belongs to, from an Authorization header, or null. A
 * revoked key, a key of another kind, or anything malformed is null.
 */
export async function tenantFromKey(db, authorization) {
    const m = /^Bearer\s+(\S{20,200})$/.exec(String(authorization || ''));
    if (!m || !m[1].startsWith(KEY_PREFIX)) return null;
    await ensureKeyIndexes(db);
    const hash = hashOf(m[1]);
    const row = await db.collection('erp_integration_keys').findOne({ keyHash: hash }, { projection: { tenantId: 1, kind: 1, keyHash: 1, revokedAt: 1, lastUsedAt: 1 } });
    if (!row || row.kind !== KIND || row.revokedAt) return null;
    if (!timingSafeEqual(Buffer.from(row.keyHash, 'hex'), Buffer.from(hash, 'hex'))) return null;
    // Recorded at most once a minute, so a busy run does not write on every call.
    if (!row.lastUsedAt || Date.now() - new Date(row.lastUsedAt).getTime() > 60000) {
        await db.collection('erp_integration_keys').updateOne({ _id: row._id }, { $set: { lastUsedAt: new Date() } });
    }
    return { tenantId: row.tenantId, keyId: String(row._id) };
}
