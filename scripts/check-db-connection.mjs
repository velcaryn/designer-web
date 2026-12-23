#!/usr/bin/env node
/**
 * The shared database connection must survive a failed start. Guards the rules
 * in lib/sharedConnection.mjs, and that lib/mongodb.js stays the only place the
 * app makes a client and is only ever awaited inside a request.
 *
 * Before this, one failed look-up of the database was kept and given to every
 * later request on that server copy. A rep's sign-in failed that way on 23
 * December 2026 (docs/VELBIZ_CLOUD.md, "The database").
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { sharedConnection } from '../lib/sharedConnection.mjs';

const stray = [];
process.on('unhandledRejection', (err) => stray.push(err));

// Fails `times` times, then gives a numbered connection.
function opener(times) {
    const calls = { n: 0 };
    return [calls, async () => {
        calls.n++;
        if (calls.n <= times) throw new Error(`down ${calls.n}`);
        return { id: calls.n };
    }];
}
const quick = { waitMs: 1 };
let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed++;
    } catch (err) {
        console.error(`check:db-connection - FAILED: ${name}\n  ${err.message}`);
        process.exitCode = 1;
    }
}

await test('nothing is opened until it is awaited', async () => {
    const [calls, open] = opener(0);
    const c = sharedConnection(open, quick);
    await new Promise((r) => setImmediate(r));
    assert.equal(calls.n, 0);
    assert.equal((await c).id, 1);
});
await test('callers share one connection, together and later', async () => {
    const [calls, open] = opener(0);
    const c = sharedConnection(open, quick);
    const got = await Promise.all([c, c, c].map(async (x) => await x));
    assert.ok(got.every((g) => g === got[0]));
    assert.equal(await c, got[0]);
    assert.equal(calls.n, 1);
});
await test('a quick failure is tried once more', async () => {
    const [calls, open] = opener(1);
    assert.equal((await sharedConnection(open, quick)).id, 2);
    assert.equal(calls.n, 2);
});
await test('a lasting failure reaches the caller, and the next caller starts afresh', async () => {
    const [calls, open] = opener(2);
    const c = sharedConnection(open, quick);
    await assert.rejects(async () => await c, /down 2/);
    assert.equal((await c).id, 3);
    assert.equal(calls.n, 3);
});
await test('a slow failure is not tried again for the same caller', async () => {
    const [calls, open] = opener(1);
    const c = sharedConnection(open, { ...quick, retryWithinMs: -1 });
    await assert.rejects(async () => await c, /down 1/);
    assert.equal(calls.n, 1);
});
await test('copies of the module share one connection through the store', async () => {
    const [calls, open] = opener(0);
    const store = {};
    assert.equal(await sharedConnection(open, { ...quick, store }), await sharedConnection(open, { ...quick, store }));
    assert.equal(calls.n, 1);
});
await test('only lib/mongodb.js makes a client, and others only await it', async () => {
    const wrong = [];
    for (const dir of ['app', 'lib', 'components']) {
        for (const f of readdirSync(dir, { recursive: true })) {
            const path = `${dir}/${f}`;
            if (!/\.(m?js|jsx)$/.test(f) || path === 'lib/mongodb.js') continue;
            const code = readFileSync(path, 'utf8');
            if (/new MongoClient\(/.test(code)) wrong.push(`${path}: new MongoClient`);
            // Awaited while the module loads, it would connect during start-up again.
            if (/^(?:export )?(?:const|let|var) [^\n]*await clientPromise/m.test(code)) wrong.push(`${path}: awaited outside a function`);
        }
    }
    assert.deepEqual(wrong, []);
    const own = readFileSync('lib/mongodb.js', 'utf8');
    assert.match(own, /sharedConnection\(open/, 'lib/mongodb.js does not use sharedConnection');
    assert.doesNotMatch(own, /_mongoClientPromise/, 'lib/mongodb.js keeps the first attempt again');
});
await new Promise((r) => setTimeout(r, 5));
await test('no failure is left unhandled', async () => assert.equal(stray.length, 0));

if (!process.exitCode) console.log(`check:db-connection - ${passed} tests passed`);
