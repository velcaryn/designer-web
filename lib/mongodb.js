import { MongoClient } from 'mongodb';
import { sharedConnection } from './sharedConnection.mjs';

/**
 * The one MongoDB connection for VelBiz Cloud, and the one place its
 * database name is decided.
 *
 * WHY THE NAME COMES FROM AN ENV VAR AND DEFAULTS TO DEV
 *
 * The code this came from chose its database from NODE_ENV. `next start`
 * sets NODE_ENV to production even on a laptop, so a local production build
 * quietly read and wrote the live database. Here the live database is used
 * only when CLOUD_DB_NAME says so, which is set on the production Netlify
 * site and nowhere else. Anything unconfigured lands in velbiz_dev.
 *
 * Code carried over from the source repo still names a database in a few
 * calls. Every call, with any name or none, resolves to DB_NAME,
 * so no path can reach another product's database by accident.
 */
export const DB_NAME = process.env.CLOUD_DB_NAME || 'velbiz_dev';

const uri = process.env.MONGODB_URI;

if (!uri) {
    throw new Error('Please add your Mongo URI to .env.local (MONGODB_URI)');
}

async function open() {
    const client = new MongoClient(uri, {});
    try {
        await client.connect();
    } catch (err) {
        // Let go of its sockets and timers; the next attempt uses a new client.
        await client.close().catch(() => {});
        throw err;
    }
    const originalDb = client.db.bind(client);
    client.db = (_ignoredName, opts) => originalDb(DB_NAME, opts);
    return client;
}

// Kept on the global, so the connection is reused across HMR reloads in
// development and across invocations that share a Node process in production.
global._mongoConnection ??= {};

/**
 * The shared MongoClient. Use it as `await clientPromise`, inside a request:
 * awaiting it is what opens the connection. A failed start is tried again and
 * then forgotten, never kept (see sharedConnection.mjs): a server copy that
 * kept one answered every sign-in with an error, and told every signed-in rep
 * they were signed out, until it was replaced.
 */
const clientPromise = sharedConnection(open, {
    store: global._mongoConnection,
    // The name and code only: a driver's message can carry the host.
    onFailure: (err, again) => console.error(`[db] connection failed${again ? ', trying once more' : ''}:`, err?.name, err?.code ?? ''),
});

export default clientPromise;
