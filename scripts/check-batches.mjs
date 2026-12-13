#!/usr/bin/env node
/**
 * Guards batch and expiry tracking (lib/cloud/inventory/batches.js).
 *
 *  1. THE RULES. Expiry reading, earliest-expiry-first issue, and the move
 *     checks are pure functions, so they are tested here directly against
 *     the cases that matter on a pharmacy shelf: a month-only expiry, an
 *     expired batch, stock that predates batches, one batch with two dates.
 *
 *  2. ABSENT MEANS OFF. A tenant with no settings must get no batch rules,
 *     or every existing tenant's receiving breaks the day this ships.
 *
 *  3. NO WRITER BYPASSES THE RULES. Every file that inserts into
 *     erp_stock_moves must load the tenant's settings through
 *     lib/cloud/inventory/stockServer.js. A new stock writer that does not
 *     would write batchless moves into a batch-tracked warehouse, and the
 *     per-batch counts would silently stop adding up.
 *
 * Run via `npm run verify`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
    parseExpiry, formatExpiry, expiryStatus, daysToExpiry, allocateFefo,
    checkBatchMove, resolveInventorySettings, defaultInventorySettings,
    sanitizeInventorySettings, computeBatchBalances, sanitizeLineBatches, NO_BATCH,
} from '../lib/cloud/inventory/batches.js';

const problems = [];
const eq = (label, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g !== w) problems.push(`${label}: got ${g}, want ${w}`);
};
const iso = d => (d ? d.toISOString().slice(0, 10) : null);

// 1a. Reading an expiry.
eq('10/31 is the end of Oct 2031', iso(parseExpiry('10/31')), '2031-10-31');
eq('MM/YYYY', iso(parseExpiry('02/2028')), '2028-02-29');
eq('month input', iso(parseExpiry('2030-12')), '2030-12-31');
eq('full date', iso(parseExpiry('2030-06-15')), '2030-06-15');
eq('DD/MM/YYYY', iso(parseExpiry('15/06/2030')), '2030-06-15');
eq('month 13 is refused', parseExpiry('13/2030'), null);
eq('31 Feb is refused', parseExpiry('2030-02-31'), null);
eq('empty is none', parseExpiry(''), null);
eq('formatted month-end', formatExpiry(parseExpiry('10/2031')), '10/2031');
eq('formatted mid-month', formatExpiry(parseExpiry('2030-06-15')), '15/06/2030');

// 1b. Status around the boundary. An expiry is usable through its last day.
const now = new Date(Date.UTC(2026, 11, 12));
eq('expires today is still usable', expiryStatus(parseExpiry('2026-12-12'), 90, now), 'expiring');
eq('expired yesterday', expiryStatus(parseExpiry('2026-12-11'), 90, now), 'expired');
eq('inside the window', expiryStatus(parseExpiry('02/2027'), 90, now), 'expiring');
eq('outside the window', expiryStatus(parseExpiry('10/2031'), 90, now), 'ok');
eq('no expiry, no status', expiryStatus(null, 90, now), null);
eq('days to end of month', daysToExpiry(parseExpiry('12/2026'), now), 19);

// 1c. Earliest expiry first, expired skipped, undated and unbatched last.
const shelf = [
    { batchNo: 'LATE', expiryDate: parseExpiry('10/2031'), qty: 50 },
    { batchNo: null, expiryDate: null, qty: 100 },
    { batchNo: 'OLD', expiryDate: parseExpiry('06/2026'), qty: 30 },
    { batchNo: 'SOON', expiryDate: parseExpiry('03/2027'), qty: 20 },
    { batchNo: 'NODATE', expiryDate: null, qty: 5 },
];
const plan = allocateFefo(shelf, 80, { now });
eq('FEFO order', plan.allocations.map(a => `${a.batchNo}:${a.qty}`), ['SOON:20', 'LATE:50', 'NODATE:5', 'null:5']);
eq('expired stock reported, not issued', plan.expiredQty, 30);
eq('no shortfall', plan.shortfall, 0);
eq('shortfall when short', allocateFefo(shelf, 500, { now }).shortfall, 325);
eq('allowExpired issues the expired batch first', allocateFefo(shelf, 10, { now, allowExpired: true }).allocations[0].batchNo, 'OLD');

// 1d. Move checks.
const on = { batchTracking: true, expiryTracking: true };
const moves = [
    { itemId: 'A', warehouseId: 'W1', type: 'in', qty: 60, batchNo: 'B1', expiryDate: parseExpiry('11/2031'), createdAt: '2026-12-01' },
    { itemId: 'A', warehouseId: 'W1', type: 'out', qty: 10, batchNo: 'B1', createdAt: '2026-12-02' },
    { itemId: 'A', warehouseId: 'W1', type: 'in', qty: 7, createdAt: '2026-11-01' },
];
const balances = computeBatchBalances(moves);
eq('balance per batch', balances.find(b => b.batchNo === 'B1').qty, 50);
eq('unbatched stock is kept', balances.find(b => b.batchNo === null).qty, 7);
const base = { settings: on, itemId: 'A', warehouseId: 'W1', balances, now };
eq('receipt needs a batch', checkBatchMove({ ...base, type: 'in', qty: 5, batchNo: '' }).error, 'A batch number is required while batch tracking is on.');
eq('receipt needs an expiry', checkBatchMove({ ...base, type: 'in', qty: 5, batchNo: 'NEW' }).error, 'An expiry date is required for batch NEW.');
eq('a known batch inherits its expiry', iso(checkBatchMove({ ...base, type: 'in', qty: 5, batchNo: 'b1' }).expiryDate), '2031-11-30');
if (!checkBatchMove({ ...base, type: 'in', qty: 5, batchNo: 'B1', expiry: '10/2031' }).error) problems.push('one batch with two expiries was accepted');
if (!checkBatchMove({ ...base, type: 'in', qty: 5, batchNo: 'X', expiry: '14/2031' }).error) problems.push('an unreadable expiry was accepted');
eq('issue with no batch is automatic', checkBatchMove({ ...base, type: 'out', qty: 5, batchNo: '' }).auto, true);
if (!checkBatchMove({ ...base, type: 'out', qty: 51, batchNo: 'B1' }).error) problems.push('issuing more than a batch holds was accepted');
eq('issue from the no-batch remainder', checkBatchMove({ ...base, type: 'out', qty: 7, batchNo: NO_BATCH }).batchNo, null);
if (!checkBatchMove({ ...base, type: 'adjustment', qty: -1, batchNo: '' }).error) problems.push('a negative adjustment without a batch was accepted');

const expiredShelf = computeBatchBalances([{ itemId: 'A', warehouseId: 'W1', type: 'in', qty: 5, batchNo: 'EXP', expiryDate: parseExpiry('01/2026'), createdAt: '2025-01-01' }]);
if (!checkBatchMove({ ...base, balances: expiredShelf, type: 'out', qty: 1, batchNo: 'EXP' }).error) problems.push('an expired batch was issued with blockExpiredIssue on');
if (checkBatchMove({ ...base, balances: expiredShelf, type: 'adjustment', qty: -5, batchNo: 'EXP' }).error) problems.push('an expired batch could not be written off');

// 2. Absent means off; signup defaults by business type.
eq('absent settings are off', resolveInventorySettings({}).batchTracking, false);
eq('off means no rules', checkBatchMove({ settings: {}, type: 'in', qty: 5, itemId: 'A', warehouseId: 'W1', batchNo: '', balances: [] }).error, undefined);
eq('expiry needs batches', sanitizeInventorySettings({ batchTracking: false, expiryTracking: true }).expiryTracking, false);
eq('Distribution starts on', defaultInventorySettings('Distribution').expiryTracking, true);
eq('Services starts off', defaultInventorySettings('Services').batchTracking, false);
eq('alert days are bounded', sanitizeInventorySettings({ batchTracking: true, expiryAlertDays: 99999 }).expiryAlertDays, 730);
eq('line batches drop empties', sanitizeLineBatches([{ batchNo: 'x1', expiryDate: '2031-10-31', qty: 3 }, { batchNo: 'y', qty: 0 }])?.length, 1);

// 3. Every stock writer goes through stockServer.
const walk = (dir, out = []) => {
    for (const e of readdirSync(dir)) {
        if (e === 'node_modules' || e.startsWith('.')) continue;
        const f = join(dir, e);
        if (statSync(f).isDirectory()) walk(f, out); else if (/\.m?jsx?$/.test(e)) out.push(f);
    }
    return out;
};
const writers = ['app', 'lib'].flatMap(d => walk(d)).filter(f => {
    const src = readFileSync(f, 'utf8');
    return /collection\(['"]erp_stock_moves['"]\)\s*\.\s*insert(One|Many)/.test(src);
});
for (const f of writers) {
    if (!readFileSync(f, 'utf8').includes('@/lib/cloud/inventory/stockServer')) {
        problems.push(`${f} writes stock moves without lib/cloud/inventory/stockServer.js, so it ignores the tenant's batch settings.`);
    }
}
if (writers.length === 0) problems.push('found no stock-move writers at all. Update this script if the collection was renamed.');

if (problems.length) {
    console.error('check:batches - FAILED\n');
    for (const p of problems) console.error(`  - ${p}\n`);
    process.exit(1);
}
console.log(`check:batches - clean (expiry, FEFO and move rules hold; ${writers.length} stock writer(s) all batch-aware)`);
