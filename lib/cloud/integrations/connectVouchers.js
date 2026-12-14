import { postVoucher } from '@/lib/cloud/accounting/voucherEngine';
import { createLedger } from '@/lib/cloud/accounting/coa';
import { ACCOUNT_GROUPS } from '@/lib/cloud/accounting/groups';

/**
 * VOUCHERS FROM VELCARYN CONNECT, INTO THIS COMPANY'S BOOKS.
 *
 * A hospital on Velcaryn Connect posts what its bills, payments and claim
 * settlements mean in double entry. Each voucher arrives balanced, with
 * ledger names and the group each ledger belongs in. Here, each one is:
 *
 *   - checked: a known type, a real date, two to sixty entries, amounts to
 *     the paisa that balance, a ledger name and a group this company has;
 *   - given its ledgers: an existing ledger of that name (whatever its case)
 *     is used when it sits in the same group, refused when it sits in another
 *     (posting a receipt into an expense would be worse than not posting),
 *     and a missing one is created under its group;
 *   - posted through the voucher engine, keyed by the hospital and Connect's
 *     own reference, so the same voucher sent twice is one voucher ("exists").
 *
 * The answer is per voucher, and a refusal says why in words a person at the
 * hospital can act on. Nothing internal is sent back.
 */

export const MAX_VOUCHERS = 50;
const MAX_ENTRIES = 60;
const TYPES = { sales: 'sales', credit_note: 'credit_note', receipt: 'receipt', payment: 'payment', journal: 'journal' };
const REF = /^[A-Za-z0-9_-]{4,80}$/;
const HOSPITAL = /^[A-Za-z0-9_-]{2,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The same group under its other common name.
const GROUP_ALIASES = { 'suspense a/c': 'suspense account' };
const P = n => Math.round(Number(n) * 100);
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001F\u007F<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function groupCodeOf(name) {
    const lower = String(name || '').trim().toLowerCase();
    const wanted = GROUP_ALIASES[lower] || lower;
    return ACCOUNT_GROUPS.find(g => g.name.toLowerCase() === wanted)?.code || null;
}
const groupName = code => ACCOUNT_GROUPS.find(g => g.code === code)?.name || code;

/** A voucher as it may be posted, or the reason it may not. */
export function checkVoucher(v) {
    if (!v || typeof v !== 'object') return { problem: 'Not a voucher.' };
    if (!REF.test(String(v.ref || ''))) return { problem: 'The voucher has no usable reference.' };
    if (!TYPES[v.type]) return { problem: `"${text(v.type, 20)}" is not a voucher type this company takes.` };
    const date = String(v.date || '');
    const when = new Date(`${date}T00:00:00Z`);
    if (!DAY.test(date) || Number.isNaN(when.getTime()) || when.toISOString().slice(0, 10) !== date) return { problem: 'The voucher has no valid date.' };
    if (!Array.isArray(v.entries) || v.entries.length < 2 || v.entries.length > MAX_ENTRIES) return { problem: `A voucher needs between 2 and ${MAX_ENTRIES} entries.` };
    const entries = [];
    let debit = 0;
    let credit = 0;
    for (const [i, e] of v.entries.entries()) {
        const ledger = text(e?.ledger, 80);
        const groupCode = groupCodeOf(e?.group);
        const amount = Number(e?.amount);
        if (!ledger) return { problem: `Entry ${i + 1} names no ledger.` };
        if (!groupCode) return { problem: `"${ledger}" is in a group this company does not have (${text(e?.group, 40) || 'none given'}).` };
        if (e?.side !== 'debit' && e?.side !== 'credit') return { problem: `Entry ${i + 1} is neither a debit nor a credit.` };
        if (!Number.isFinite(amount) || amount <= 0 || Math.abs(P(amount) - amount * 100) > 1e-6) return { problem: `Entry ${i + 1} has an amount that is not money to the paisa.` };
        if (e.side === 'debit') debit += P(amount); else credit += P(amount);
        entries.push({ ledger, groupCode, side: e.side, amount: P(amount) / 100 });
    }
    if (debit !== credit) return { problem: `The voucher does not balance: debits ${debit / 100}, credits ${credit / 100}.` };
    return {
        voucher: {
            ref: v.ref, type: TYPES[v.type], date,
            number: text(v.number, 40), reference: text(v.reference, 40), narration: text(v.narration, 240),
            entries,
        },
    };
}

/** This company's ledger by name, in the right group: found, or created. */
async function ledgerFor(db, tenantId, name, groupCode, cache) {
    const key = `${name.toLowerCase()}|${groupCode}`;
    if (cache.has(key)) return cache.get(key);
    const find = () => db.collection('erp_ledgers').findOne(
        { tenantId, name: { $regex: `^${escapeRegex(name)}$`, $options: 'i' }, active: { $ne: false } },
        { projection: { _id: 1, groupCode: 1, name: 1 } }
    );
    let found = await find();
    if (!found) {
        try {
            const made = await createLedger(db, tenantId, { name, groupCode, description: 'Created for vouchers from Velcaryn Connect.' });
            found = { _id: made._id, groupCode: made.groupCode, name: made.name };
        } catch {
            // Made by a voucher posted at the same moment: use that one.
            found = await find();
            if (!found) throw new Error('ledger');
        }
    }
    const out = found.groupCode === groupCode
        ? { id: String(found._id) }
        : { problem: `"${found.name}" is a ledger here under ${groupName(found.groupCode)}, but Velcaryn Connect posts it under ${groupName(groupCode)}. Rename one of them.` };
    cache.set(key, out);
    return out;
}

// The voucher engine's own words, safe to pass on; anything else is not.
const ENGINE_REASONS = [/^Voucher is unbalanced/, /^Entry #\d+/, /^A voucher must contain/, /^Ledger not found/, /^Could not allocate a unique voucher number/];
const reasonOf = err => (ENGINE_REASONS.some(r => r.test(String(err?.message || ''))) ? String(err.message).slice(0, 300) : 'This company could not post the voucher. Try again later.');

/** Posts each voucher once, answering for every one. */
export async function postConnectVouchers(db, tenantId, { hospital, vouchers }) {
    const results = [];
    const cache = new Map();
    for (const raw of vouchers) {
        const ref = typeof raw?.ref === 'string' ? raw.ref.slice(0, 80) : '';
        const checked = checkVoucher(raw);
        if (checked.problem) {
            results.push({ ref, status: 'refused', reason: checked.problem });
            continue;
        }
        const v = checked.voucher;
        try {
            const entries = [];
            let refusal = null;
            for (const e of v.entries) {
                const led = await ledgerFor(db, tenantId, e.ledger, e.groupCode, cache);
                if (led.problem) { refusal = led.problem; break; }
                entries.push({ ledgerId: led.id, entryType: e.side, amount: e.amount });
            }
            if (refusal) {
                results.push({ ref, status: 'refused', reason: refusal });
                continue;
            }
            const posted = await postVoucher(db, tenantId, {
                voucherType: v.type,
                date: v.date,
                narration: v.narration,
                referenceNo: v.reference || v.number || '',
                linkedDocumentType: 'velcaryn_connect',
                linkedDocumentId: v.ref,
                entries,
                sourceRef: `connect:${hospital}:${v.ref}`,
            });
            results.push({ ref, status: posted.duplicate ? 'exists' : 'posted', voucherNumber: posted.voucherNumber || null });
        } catch (err) {
            console.error('[connect vouchers] a voucher was not posted:', err?.message);
            results.push({ ref, status: 'refused', reason: reasonOf(err) });
        }
    }
    return results;
}

export function checkSource(source) {
    return source && source.system === 'velcaryn-connect' && HOSPITAL.test(String(source.hospital || '')) ? String(source.hospital) : null;
}
