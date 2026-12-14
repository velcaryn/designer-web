/**
 * VelBiz Cloud - batch and expiry tracking (client-safe half).
 *
 * Two tenant settings, both off unless a tenant turns them on:
 *
 *   batchTracking   every stock move names a batch, and stock is counted per
 *                   batch as well as per item and warehouse.
 *   expiryTracking  every batch carries an expiry date. Needs batchTracking:
 *                   an expiry belongs to a batch, never to an item.
 *
 * WHY ABSENT MEANS OFF
 *
 * Turning batch tracking on makes receiving stricter (no batch, no receipt).
 * A tenant already receiving stock without batches must not wake up to a
 * refused receipt because this shipped, so an unset value is off, and only a
 * tenant whose record says otherwise gets the rules. New Distribution and
 * Manufacturing signups have it written on at signup instead
 * (defaultInventorySettings below).
 *
 * WHY AN EXPIRY IS THE END OF A MONTH
 *
 * Packs print expiry as a month ("EXP 10/2031"), and the industry reading is
 * "usable to the end of that month". A month-only expiry is stored as the
 * last day of that month, so "expired" is exact rather than a month early.
 *
 * Stock that was received before batches were turned on sits in a batch with
 * no number (batchNo null). It is still counted, still issued (last, after
 * every dated batch), and shown as "No batch". Nothing is rewritten.
 *
 * Deliberately ZERO imports: used by client components, server routes, and
 * scripts/check-batches.mjs alike.
 */

export const INVENTORY_DEFAULTS = Object.freeze({
    batchTracking: false,
    expiryTracking: false,
    expiryAlertDays: 90,
    blockExpiredIssue: true,
});

/** Business types (the signup form's list) that start with batches on. */
export const BATCH_FIRST_BUSINESS_TYPES = ['Distribution', 'Manufacturing'];

/** The value the UI sends to mean "the stock that has no batch number". */
export const NO_BATCH = '__none__';

const MAX_ALERT_DAYS = 730;
const DAY_MS = 24 * 60 * 60 * 1000;

function clampInt(v, min, max, fallback) {
    const n = Number.parseInt(v, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

/** Only known keys, only booleans and a bounded integer. Never persists anything else. */
export function sanitizeInventorySettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const batchTracking = r.batchTracking === true;
    return {
        batchTracking,
        expiryTracking: batchTracking && r.expiryTracking === true,
        expiryAlertDays: clampInt(r.expiryAlertDays, 1, MAX_ALERT_DAYS, INVENTORY_DEFAULTS.expiryAlertDays),
        blockExpiredIssue: r.blockExpiredIssue !== false,
    };
}

/** The settings in force for a tenant document. Absent means off (see header). */
export function resolveInventorySettings(tenant) {
    return sanitizeInventorySettings(tenant?.inventorySettings);
}

/** What a new tenant of this business type starts with. */
export function defaultInventorySettings(businessType) {
    const on = BATCH_FIRST_BUSINESS_TYPES.includes(String(businessType || '').trim());
    return sanitizeInventorySettings({ batchTracking: on, expiryTracking: on });
}

/** "  ab 12-x " -> "AB 12-X". Empty string when there is no batch number. */
export function normalizeBatchNo(value) {
    return String(value ?? '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 40);
}

function lastDayOfMonth(year, month1to12) {
    return new Date(Date.UTC(year, month1to12, 0));
}

function validYear(y) {
    return y >= 2000 && y <= 2100;
}

/**
 * Reads an expiry as typed on a pack, a form or a CSV. Returns a Date at UTC
 * midnight, or null when the input is empty or unreadable.
 *
 *   2031-10, 10/2031, 10/31, 10-31   -> 31 Oct 2031 (the end of the month)
 *   2031-10-15, 15/10/2031           -> 15 Oct 2031
 */
export function parseExpiry(input) {
    if (input instanceof Date) {
        return Number.isNaN(input.getTime()) ? null
            : new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()));
    }
    const s = String(input ?? '').trim();
    if (!s) return null;

    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/);
    if (m) {
        const [y, mo, d] = [+m[1], +m[2], +m[3]];
        if (!validYear(y) || mo < 1 || mo > 12) return null;
        const date = new Date(Date.UTC(y, mo - 1, d));
        return date.getUTCMonth() === mo - 1 ? date : null;
    }

    m = s.match(/^(\d{4})-(\d{1,2})$/);
    if (m) {
        const [y, mo] = [+m[1], +m[2]];
        return validYear(y) && mo >= 1 && mo <= 12 ? lastDayOfMonth(y, mo) : null;
    }

    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) {
        const [d, mo, y] = [+m[1], +m[2], +m[3]];
        if (!validYear(y) || mo < 1 || mo > 12) return null;
        const date = new Date(Date.UTC(y, mo - 1, d));
        return date.getUTCMonth() === mo - 1 ? date : null;
    }

    m = s.match(/^(\d{1,2})[/.-](\d{2}|\d{4})$/);
    if (m) {
        const mo = +m[1];
        const y = m[2].length === 2 ? 2000 + +m[2] : +m[2];
        return validYear(y) && mo >= 1 && mo <= 12 ? lastDayOfMonth(y, mo) : null;
    }

    return null;
}

function toDate(value) {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

/** "10/2031" for an end-of-month expiry, "15/10/2031" otherwise, "" for none. */
export function formatExpiry(value) {
    const d = toDate(value);
    if (!d) return '';
    const day = d.getUTCDate();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = d.getUTCFullYear();
    const isMonthEnd = lastDayOfMonth(yyyy, d.getUTCMonth() + 1).getUTCDate() === day;
    return isMonthEnd ? `${mm}/${yyyy}` : `${String(day).padStart(2, '0')}/${mm}/${yyyy}`;
}

/** The value an <input type="month"> wants: "2031-10". */
export function expiryToMonthInput(value) {
    const d = toDate(value);
    if (!d) return '';
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Whole days from today (UTC) to the expiry day, inclusive of the expiry day:
 * 0 means it expires today and is still usable today, -1 means expired.
 */
export function daysToExpiry(value, now = new Date()) {
    const d = toDate(value);
    if (!d) return null;
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const exp = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return Math.round((exp - today) / DAY_MS);
}

/** 'expired' | 'expiring' | 'ok', or null when the batch has no expiry. */
export function expiryStatus(value, alertDays = INVENTORY_DEFAULTS.expiryAlertDays, now = new Date()) {
    const days = daysToExpiry(value, now);
    if (days === null) return null;
    if (days < 0) return 'expired';
    if (days <= alertDays) return 'expiring';
    return 'ok';
}

/** Signed effect of one move on stock: out subtracts, in adds, adjustment is already signed. */
export function signedMoveQty(move) {
    const qty = Number(move?.qty) || 0;
    return move?.type === 'out' ? -Math.abs(qty) : qty;
}

export function batchKey(itemId, warehouseId, batchNo) {
    return `${itemId}::${warehouseId}::${batchNo || ''}`;
}

/**
 * Per item, warehouse and batch: quantity on hand and the batch's expiry.
 * A batch's expiry is the first one recorded for that item and batch number
 * in ANY warehouse: the date is a property of the lot, not of where it sits.
 * Returns an array; zero balances are kept so callers can see a batch that
 * ran out.
 */
export function computeBatchBalances(moves) {
    const lotExpiry = new Map(); // `${itemId}::${batchNo}` -> Date
    const lotMrp = new Map(); // `${itemId}::${batchNo}` -> MRP on the latest receipt
    const sorted = [...(moves || [])].sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    for (const m of sorted) {
        if (!m.batchNo) continue;
        const lot = `${m.itemId}::${m.batchNo}`;
        if (m.expiryDate && !lotExpiry.has(lot)) lotExpiry.set(lot, toDate(m.expiryDate));
        if (Number(m.mrp) > 0) lotMrp.set(lot, Number(m.mrp));
    }

    const balances = new Map();
    for (const m of sorted) {
        const batchNo = m.batchNo || null;
        const key = batchKey(m.itemId, m.warehouseId, batchNo);
        if (!balances.has(key)) {
            balances.set(key, {
                itemId: m.itemId,
                warehouseId: m.warehouseId,
                batchNo,
                expiryDate: batchNo ? (lotExpiry.get(`${m.itemId}::${batchNo}`) || null) : null,
                mrp: batchNo ? (lotMrp.get(`${m.itemId}::${batchNo}`) || null) : null,
                qty: 0,
            });
        }
        balances.get(key).qty += signedMoveQty(m);
    }
    for (const b of balances.values()) b.qty = Math.round(b.qty * 1000) / 1000;
    return [...balances.values()];
}

/** The expiry already on record for this item's batch, from balances, or null. */
export function knownLotExpiry(balances, itemId, batchNo) {
    if (!batchNo) return null;
    const hit = (balances || []).find(b => b.itemId === itemId && b.batchNo === batchNo && b.expiryDate);
    return hit ? toDate(hit.expiryDate) : null;
}

function sameDay(a, b) {
    return a && b && a.getUTCFullYear() === b.getUTCFullYear()
        && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();
}

/**
 * Order for issuing stock: First Expiry, First Out. Dated batches by expiry,
 * then batches with a number but no date, then the no-batch remainder. Ties
 * go by batch number so the same stock always allocates the same way.
 */
export function fefoOrder(a, b) {
    const rank = x => (x.expiryDate ? 0 : x.batchNo ? 1 : 2);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.expiryDate && b.expiryDate) {
        const diff = toDate(a.expiryDate) - toDate(b.expiryDate);
        if (diff !== 0) return diff;
    }
    return String(a.batchNo || '').localeCompare(String(b.batchNo || ''));
}

/**
 * Splits `qty` across the batches of ONE item in ONE warehouse, earliest
 * expiry first. Expired batches are skipped unless `allowExpired`.
 * Returns { allocations: [{ batchNo, expiryDate, qty }], shortfall, expiredQty }
 * where expiredQty is stock that was there but skipped for being expired.
 */
export function allocateFefo(batches, qty, { allowExpired = false, now = new Date() } = {}) {
    let remaining = Math.abs(Number(qty) || 0);
    const allocations = [];
    let expiredQty = 0;
    for (const b of [...(batches || [])].filter(x => x.qty > 0).sort(fefoOrder)) {
        const expired = expiryStatus(b.expiryDate, 0, now) === 'expired';
        if (expired && !allowExpired) { expiredQty += b.qty; continue; }
        if (remaining <= 0) break;
        const take = Math.min(remaining, b.qty);
        allocations.push({ batchNo: b.batchNo || null, expiryDate: b.expiryDate || null, mrp: b.mrp || null, qty: take });
        remaining = Math.round((remaining - take) * 1000) / 1000;
    }
    return { allocations, shortfall: remaining, expiredQty };
}

/**
 * Checks one batch-carrying stock move against the tenant's settings and the
 * balances on record. Pure: the caller loads balances and writes the move.
 *
 * `batchNo` may be NO_BATCH (the no-batch remainder) or '' (for an issue:
 * "allocate for me", which this function reports as { auto: true }).
 *
 * Returns { error } or { batchNo, expiryDate, auto }.
 */
export function checkBatchMove({ settings, type, qty, itemId, warehouseId, batchNo, expiry, balances, now = new Date() }) {
    const s = sanitizeInventorySettings(settings);
    if (!s.batchTracking) return { batchNo: null, expiryDate: null, auto: false };

    const isIssue = type === 'out' || (type === 'adjustment' && qty < 0);
    const raw = String(batchNo ?? '').trim();
    const wantsNoBatch = raw === NO_BATCH;
    const no = wantsNoBatch ? null : normalizeBatchNo(raw);

    if (isIssue) {
        if (!no && !wantsNoBatch) {
            if (type === 'adjustment') return { error: 'Choose the batch this adjustment applies to.' };
            return { batchNo: null, expiryDate: null, auto: true };
        }
        const here = (balances || []).find(b => b.itemId === itemId && b.warehouseId === warehouseId && (b.batchNo || null) === no);
        const onHand = here?.qty || 0;
        const need = Math.abs(qty);
        const label = no ? `batch ${no}` : 'stock with no batch';
        if (onHand < need) return { error: `Only ${onHand} on hand in ${label} at this warehouse; ${need} requested.` };
        if (type === 'out' && s.blockExpiredIssue && expiryStatus(here?.expiryDate, 0, now) === 'expired') {
            return { error: `Batch ${no} expired on ${formatExpiry(here.expiryDate)}. Expired stock can only be written off with an adjustment.` };
        }
        return { batchNo: no, expiryDate: here?.expiryDate || null, auto: false };
    }

    // Stock coming in (an in move, or a positive adjustment).
    if (wantsNoBatch || !no) return { error: 'A batch number is required while batch tracking is on.' };
    const known = knownLotExpiry(balances, itemId, no);
    const given = parseExpiry(expiry);
    if (String(expiry ?? '').trim() && !given) return { error: `Could not read the expiry "${expiry}". Use MM/YYYY.` };
    if (known && given && !sameDay(known, given)) {
        return { error: `Batch ${no} is already recorded with expiry ${formatExpiry(known)}, not ${formatExpiry(given)}. One batch has one expiry.` };
    }
    const expiryDate = given || known || null;
    if (s.expiryTracking && !expiryDate) return { error: `An expiry date is required for batch ${no}.` };
    return { batchNo: no, expiryDate, auto: false };
}

/** Sanitizes the batch lines carried on a document line item (invoice, sales order). */
export function sanitizeLineBatches(raw) {
    if (!Array.isArray(raw)) return undefined;
    const out = raw.slice(0, 20).map(b => ({
        batchNo: b?.batchNo ? normalizeBatchNo(b.batchNo) : null,
        expiryDate: parseExpiry(b?.expiryDate) || null,
        qty: Math.abs(Number(b?.qty) || 0),
    })).filter(b => b.qty > 0);
    return out.length ? out : undefined;
}

/** "Batch 648024NB2, Exp 10/2031 (60)" lines for a printed document. */
export function describeLineBatches(batches) {
    return (batches || []).map(b => {
        const parts = [b.batchNo ? `Batch ${b.batchNo}` : 'No batch'];
        const exp = formatExpiry(b.expiryDate);
        if (exp) parts.push(`Exp ${exp}`);
        return `${parts.join(', ')}${(batches || []).length > 1 ? ` (${b.qty})` : ''}`;
    });
}
