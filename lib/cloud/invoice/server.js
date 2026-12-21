/**
 * VelBiz Cloud - invoices, server side.
 *
 * Everything a route needs to turn a submitted invoice into a stored one that
 * cannot disagree with itself, with the stock ledger or with the books:
 *
 *   sanitizeInvoiceLines   only known line fields, of the right type
 *   priceInvoice           every amount recomputed by calc.js; browser totals ignored
 *   nextDocumentNumber     an atomic counter per type and period, no repeats
 *   planInvoiceStock       which batches each line comes out of, or why it cannot
 *   writeInvoiceStock      the stock moves for an issued invoice
 *   reverseInvoiceStock    the stock coming back when an invoice is cancelled
 *
 * Stock goes through stockServer like every other stock writer
 * (scripts/check-batches.mjs enforces it).
 */
import { ObjectId } from 'mongodb';
import { computeInvoice, resolveSupply, placeOfSupplyLabel, financialYearLabel, stateCodeOf } from './calc';
import { resolveInvoiceSettings, BILL_TYPES } from './settings';
import { buildTaxBlock } from '../accounting/tax';
import { normalizeBatchNo, parseExpiry, allocateFefo, expiryStatus, formatExpiry, sanitizeLineBatches } from '../inventory/batches';
import { loadInventorySettings, loadBatchBalances, applyToBalances } from '@/lib/cloud/inventory/stockServer';
import { unitFactor, describeStock } from '../inventory/units';
import { generateErpNumber, DOC_TYPE_CODES } from '../../erpHelpers';

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const nonNeg = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** The line fields an invoice keeps. Computed amounts are added by priceInvoice. */
export function sanitizeInvoiceLines(raw) {
    return (Array.isArray(raw) ? raw : []).slice(0, 100).map(item => {
        const line = {
            itemId: str(item?.itemId, 60) || null,
            product: str(item?.product, 200),
            description: str(item?.description, 500),
            hsnCode: str(item?.hsnCode, 20),
            manufacturer: str(item?.manufacturer, 60),
            pack: str(item?.pack, 30),
            batchNo: item?.batchNo ? normalizeBatchNo(item.batchNo) : null,
            expiryDate: parseExpiry(item?.expiryDate) || null,
            mrp: r2(nonNeg(item?.mrp)),
            qty: nonNeg(item?.qty),
            freeQty: nonNeg(item?.freeQty),
            unit: str(item?.unit || 'Nos', 20),
            unitPrice: r2(nonNeg(item?.unitPrice)),
            discountPct: Math.min(100, nonNeg(item?.discountPct)),
            taxRate: Math.min(100, nonNeg(item?.taxRate)),
        };
        const batches = sanitizeLineBatches(item?.batches);
        if (batches) line.batches = batches;
        return line;
    }).filter(l => l.product);
}

/**
 * Recomputes every amount from the lines. Returns the fields to store on the
 * document: the priced lines, the totals, the slabs and the tax block the
 * ledger posts. Whatever totals the request carried are not used.
 */
export function priceInvoice({ lines, billDiscount, freight, sellerGstin, sellerState, buyerGstin, placeOfSupply, interStateHint, roundOff = true }) {
    const supply = resolveSupply({
        sellerGstin, sellerState, buyerGstin,
        placeOfSupply, fallbackInterState: !!interStateHint,
    });
    const priced = computeInvoice({ lines, billDiscount, freight, interState: supply.interState, roundOff });
    const t = priced.totals;
    return {
        lineItems: priced.lines,
        taxSlabs: priced.slabs,
        calcVersion: 2,
        interState: supply.interState,
        placeOfSupply: supply.placeOfSupply,
        placeOfSupplyLabel: placeOfSupplyLabel(supply.placeOfSupply),
        taxType: supply.interState ? 'IGST' : 'CGST_SGST',
        grossTotal: t.grossTotal,
        lineDiscountTotal: t.lineDiscountTotal,
        subtotal: t.subtotal,
        discountType: t.billDiscountType,
        discountFlatValue: t.billDiscountType === 'flat' ? t.billDiscountValue : 0,
        discountRate: t.billDiscountType === 'percent' ? t.billDiscountValue : (t.subtotal > 0 ? r2((t.billDiscountAmount / t.subtotal) * 100) : 0),
        discountAmount: t.billDiscountAmount,
        freightAmount: t.freightAmount,
        freightTaxRate: t.freightTaxRate,
        freightTax: t.freightTax,
        taxRate: 0,
        taxAmount: t.taxTotal,
        roundOff: t.roundOff,
        grandTotal: t.grandTotal,
        totalQty: t.totalQty,
        totalFreeQty: t.totalFreeQty,
        ...buildTaxBlock({ computed: t }),
    };
}

/** The pricing inputs of a request body (or a stored document). */
export function pricingInputs(body, tenant) {
    const addr = tenant?.contact?.address || {};
    return {
        billDiscount: {
            type: body?.discountType === 'flat' ? 'flat' : 'percent',
            value: body?.discountType === 'flat' ? nonNeg(body?.discountFlatValue ?? body?.discountValue) : nonNeg(body?.discountValue ?? body?.discountRate),
        },
        freight: {
            amount: nonNeg(body?.freightAmount),
            taxRate: body?.freightTaxRate === '' || body?.freightTaxRate === undefined || body?.freightTaxRate === null ? undefined : nonNeg(body.freightTaxRate),
        },
        sellerGstin: tenant?.contact?.gstin || '',
        sellerState: addr.state || '',
        buyerGstin: body?.customer?.gstin || '',
        placeOfSupply: stateCodeOf(body?.placeOfSupply) || null,
        interStateHint: body?.taxType === 'IGST' || body?.interState === true,
    };
}

/** The per-invoice print options. */
export function sanitizePrintOptions(body, settings) {
    const c = body?.columns && typeof body.columns === 'object' ? body.columns : {};
    return {
        printLayout: body?.printLayout === 'wholesale' || (body?.printLayout === undefined && settings.wholesaleLayout) ? 'wholesale' : 'standard',
        paperSize: body?.paperSize === 'A5L' || body?.paperSize === 'A4' ? body.paperSize : settings.paperSize,
        billType: BILL_TYPES.includes(body?.billType) ? body.billType : settings.defaultBillType,
        columns: {
            freeQty: c.freeQty !== undefined ? !!c.freeQty : settings.showFreeQty,
            lineDiscount: c.lineDiscount !== undefined ? !!c.lineDiscount : settings.showLineDiscount,
            mrp: c.mrp !== undefined ? !!c.mrp : settings.showMrp,
        },
    };
}

/** What gets snapshotted from the company onto an invoice when it is issued. */
export function sellerSnapshot(tenant, settings) {
    return {
        bank: settings.bank,
        footerNote: settings.footerNote,
        // Taken at issue like the bank details, so a printed invoice keeps the
        // UPI ID it was issued with if the setting changes later.
        upi: settings.upiId ? { id: settings.upiId, name: settings.upiName || tenant?.businessName || '' } : null,
    };
}

/**
 * The next number for a document type, from an atomic counter, so two
 * invoices raised at the same moment cannot get the same number.
 *
 *   fy:        VCN-INV-26-27-0001  (resets each 1 April)
 *   calendar:  VCN-2026-INV-0001   (the original format)
 *
 * The first time a counter is used it is seeded from the highest number
 * already issued in that series, so switching to the counter never repeats
 * a number that exists.
 */
export async function nextDocumentNumber(db, tenant, docType, { date = new Date(), numbering } = {}) {
    const tenantId = tenant.tenantId;
    const prefix = tenant?.branding?.docPrefix || String(tenantId).split('-')[1] || 'DOC';
    const code = DOC_TYPE_CODES[docType] || 'DOC';
    const fy = numbering === 'fy';
    const period = fy ? financialYearLabel(date) : String(new Date(date).getFullYear());
    const base = fy ? `${prefix}-${code}-${period}-` : `${prefix}-${period}-${code}-`;
    const key = { tenantId, module: `doc:${code}:${fy ? 'fy' : 'cal'}`, year: period };
    const counters = db.collection('erp_counters');

    if (!(await counters.findOne(key))) {
        const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const last = await db.collection('tenant_documents')
            .find({ tenantId, docNumber: { $regex: `^${escaped}\\d+$` } }, { projection: { docNumber: 1 } })
            .toArray();
        const highest = last.reduce((m, d) => Math.max(m, parseInt(String(d.docNumber).slice(base.length), 10) || 0), 0);
        try {
            await counters.updateOne(key, { $max: { seq: highest } }, { upsert: true });
        } catch (err) {
            // Two requests seeding at once: the unique index lets one insert;
            // the other's $max still applies on retry.
            if (err?.code !== 11000) throw err;
            await counters.updateOne(key, { $max: { seq: highest } });
        }
    }
    const counter = await counters.findOneAndUpdate(key, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
    return `${base}${String(counter.seq).padStart(4, '0')}`;
}

/** What nextDocumentNumber would return now, without taking it. */
export async function peekDocumentNumber(db, tenant, docType, { date = new Date(), numbering } = {}) {
    const tenantId = tenant.tenantId;
    const prefix = tenant?.branding?.docPrefix || String(tenantId).split('-')[1] || 'DOC';
    const code = DOC_TYPE_CODES[docType] || 'DOC';
    const fy = numbering === 'fy';
    const period = fy ? financialYearLabel(date) : String(new Date(date).getFullYear());
    const base = fy ? `${prefix}-${code}-${period}-` : `${prefix}-${period}-${code}-`;
    const counter = await db.collection('erp_counters').findOne({ tenantId, module: `doc:${code}:${fy ? 'fy' : 'cal'}`, year: period });
    let seq = counter?.seq || 0;
    if (!counter) {
        const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const last = await db.collection('tenant_documents')
            .find({ tenantId, docNumber: { $regex: `^${escaped}\\d+$` } }, { projection: { docNumber: 1 } })
            .toArray();
        seq = last.reduce((m, d) => Math.max(m, parseInt(String(d.docNumber).slice(base.length), 10) || 0), 0);
    }
    return `${base}${String(seq + 1).padStart(4, '0')}`;
}

/** The warehouse an invoice issues from: the one asked for, else the default, else the only one. */
export async function resolveIssueWarehouse(db, tenantId, warehouseId) {
    const all = await db.collection('erp_warehouses').find({ tenantId }).toArray();
    if (warehouseId && ObjectId.isValid(warehouseId)) {
        const hit = all.find(w => String(w._id) === String(warehouseId));
        if (hit) return hit;
    }
    return all.find(w => w.isDefault) || (all.length === 1 ? all[0] : null);
}

/**
 * Which batches each line is issued from.
 *
 * A line that names a batch is issued from that batch, and refused if the
 * batch does not hold enough (paid plus free quantity) or has expired. A line
 * with no batch is issued earliest expiry first, and split into one line per
 * batch so the invoice shows exactly what left the shelf. Lines for the same
 * item share the stock. A line that is not a catalog item (a service, a
 * charge) is not stocked.
 *
 * Returns { lines, moves, errors }. Nothing is written.
 */
export async function planInvoiceStock(db, tenantId, lines, warehouse, invSettings = null, { returning = [] } = {}) {
    const settings = invSettings || await loadInventorySettings(db, tenantId);
    const catalog = await db.collection('tenant_products').find({ tenantId }, { projection: { itemId: 1, name: 1, unit: 1, unitsPerPack: 1, packUnit: 1 } }).toArray();
    const byId = new Map(catalog.map(p => [String(p.itemId), p]));
    const byName = new Map(catalog.map(p => [String(p.name || '').trim().toLowerCase(), p]));
    const resolved = lines.map(l => {
        const hit = (l.itemId && byId.get(String(l.itemId))) || byName.get(String(l.product || '').trim().toLowerCase());
        return { ...l, itemId: hit ? hit.itemId : null, _item: hit || null };
    });
    const balances = await loadBatchBalances(db, tenantId, [...resolved.map(l => l.itemId), ...returning.map(m => m.itemId)].filter(Boolean));
    // Altering an issued invoice: its own goods are counted as back on the
    // shelf before the new lines are planned, so keeping a line as it was
    // never fails for want of the stock it already took.
    for (const m of returning) applyToBalances(balances, { ...m, type: 'in' });
    const warehouseId = String(warehouse._id);
    const out = [];
    const moves = [];
    const errors = [];
    const r3 = (n) => Math.round(n * 1000) / 1000;

    for (const { _item: item, ...line } of resolved) {
        // Stock is counted in base units (pieces); the line may be in packs.
        // `need` and every balance below are base units; quantities printed
        // on the invoice stay in the line's own unit.
        const factor = item ? unitFactor(item, line.unit) : 1;
        const inLine = (base) => r3(base / factor);
        const show = (base) => (item ? describeStock(item, base) : String(base));
        const need = r3(((line.qty || 0) + (line.freeQty || 0)) * factor);
        if (!line.itemId || need <= 0) { out.push({ ...line, stocked: false }); continue; }
        const here = balances.filter(b => b.itemId === line.itemId && b.warehouseId === warehouseId);
        const mrpOf = (lotMrp) => line.mrp || (lotMrp ? Math.round(lotMrp * factor * 100) / 100 : 0);

        if (!settings.batchTracking) {
            out.push({ ...line, stocked: true });
            moves.push({ lineIndex: out.length - 1, itemId: line.itemId, qty: need, batchNo: null, expiryDate: null });
            continue;
        }

        if (line.batchNo) {
            const lot = here.find(b => b.batchNo === line.batchNo);
            const have = lot ? lot.qty : 0;
            if (have < need) {
                errors.push(`${line.product}: batch ${line.batchNo} has ${show(Math.max(0, have))} in ${warehouse.name}, the invoice needs ${show(need)}`);
                continue;
            }
            if (settings.blockExpiredIssue && expiryStatus(lot.expiryDate, 0) === 'expired') {
                errors.push(`${line.product}: batch ${line.batchNo} expired ${formatExpiry(lot.expiryDate)} and cannot be billed`);
                continue;
            }
            applyToBalances(balances, { itemId: line.itemId, warehouseId, type: 'out', qty: need, batchNo: line.batchNo });
            out.push({ ...line, stocked: true, expiryDate: lot.expiryDate || line.expiryDate || null, mrp: mrpOf(lot.mrp) });
            moves.push({ lineIndex: out.length - 1, itemId: line.itemId, qty: need, batchNo: line.batchNo, expiryDate: lot.expiryDate || null });
            continue;
        }

        const plan = allocateFefo(here, need, { allowExpired: !settings.blockExpiredIssue });
        if (plan.shortfall > 0) {
            errors.push(`${line.product}: ${show(r2(need - plan.shortfall))} of ${show(need)} in stock in ${warehouse.name}${plan.expiredQty ? ` (${show(plan.expiredQty)} more expired)` : ''}`);
            continue;
        }
        // Paid quantity is taken first, free quantity after, along the same
        // earliest-expiry order; each batch becomes its own invoice line.
        let paidLeft = r3((line.qty || 0) * factor);
        for (const a of plan.allocations) {
            const paid = Math.min(paidLeft, a.qty);
            const free = r3(a.qty - paid);
            paidLeft = r3(paidLeft - paid);
            applyToBalances(balances, { itemId: line.itemId, warehouseId, type: 'out', qty: a.qty, batchNo: a.batchNo });
            out.push({ ...line, stocked: true, qty: inLine(paid), freeQty: inLine(free), batchNo: a.batchNo, expiryDate: a.expiryDate || null, mrp: mrpOf(a.mrp) });
            moves.push({ lineIndex: out.length - 1, itemId: line.itemId, qty: a.qty, batchNo: a.batchNo, expiryDate: a.expiryDate || null });
        }
    }
    return { lines: out, moves, errors };
}

/** Writes the planned moves for an issued invoice. */
export async function writeInvoiceStock(db, { tenantId, user, doc, documentId, warehouse, moves }) {
    const revision = Number(doc.revision) || 0;
    if (!moves.length) return [];
    const now = new Date();
    const rows = [];
    for (const m of moves) {
        rows.push({
            tenantId,
            moveNumber: await generateErpNumber(tenantId, 'stockMove'),
            itemId: m.itemId,
            warehouseId: String(warehouse._id),
            type: 'out',
            qty: m.qty,
            batchNo: m.batchNo || null,
            expiryDate: m.expiryDate || null,
            reference: doc.docNumber,
            referenceType: 'invoice',
            documentId: String(documentId),
            ...(revision ? { revision } : {}),
            notes: `Invoice ${doc.docNumber}${revision ? ` (altered, version ${revision + 1})` : ''} to ${doc.customer?.name || 'customer'}`,
            by: user.email || user.username || '',
            createdAt: now,
        });
    }
    await db.collection('erp_stock_moves').insertMany(rows);
    return rows;
}

/**
 * The goods an invoice holds out of stock right now, batch for batch: every
 * stock-out it made, less everything already put back (by a cancellation
 * or by an earlier alteration). Base units.
 */
export async function invoiceStockOut(db, { tenantId, documentId }) {
    const rows = await db.collection('erp_stock_moves').find({
        tenantId, documentId: String(documentId),
        referenceType: { $in: ['invoice', 'invoice_cancel', 'invoice_alter'] },
    }).toArray();
    const net = new Map();
    for (const m of rows) {
        const key = `${m.itemId}|${m.warehouseId}|${m.batchNo || ''}`;
        const cur = net.get(key) || { itemId: m.itemId, warehouseId: m.warehouseId, batchNo: m.batchNo || null, expiryDate: m.expiryDate || null, qty: 0 };
        cur.qty += (m.type === 'out' ? 1 : -1) * (Number(m.qty) || 0);
        if (!cur.expiryDate && m.expiryDate) cur.expiryDate = m.expiryDate;
        net.set(key, cur);
    }
    return [...net.values()].map(m => ({ ...m, qty: Math.round(m.qty * 1000) / 1000 })).filter(m => m.qty > 0);
}

/**
 * Puts an invoice's goods back into stock, batch for batch: only what it
 * still holds out, so it is safe to call twice and correct after an
 * alteration. `kind` is 'cancel' or 'alter'.
 */
export async function reverseInvoiceStock(db, { tenantId, user, doc, reason = '', kind = 'cancel' }) {
    const documentId = String(doc._id);
    const held = await invoiceStockOut(db, { tenantId, documentId });
    if (!held.length) return [];
    const now = new Date();
    const rows = [];
    for (const m of held) {
        rows.push({
            tenantId,
            moveNumber: await generateErpNumber(tenantId, 'stockMove'),
            itemId: m.itemId,
            warehouseId: m.warehouseId,
            type: 'in',
            qty: m.qty,
            batchNo: m.batchNo || null,
            expiryDate: m.expiryDate || null,
            reference: doc.docNumber,
            referenceType: kind === 'alter' ? 'invoice_alter' : 'invoice_cancel',
            documentId,
            notes: kind === 'alter'
                ? `Invoice ${doc.docNumber} altered: goods returned before re-issue`
                : `Invoice ${doc.docNumber} cancelled${reason ? `: ${reason}` : ''}`,
            by: user.email || user.username || '',
            createdAt: now,
        });
    }
    await db.collection('erp_stock_moves').insertMany(rows);
    return rows;
}

export { resolveInvoiceSettings };
