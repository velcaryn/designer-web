/**
 * VelBiz Cloud - composing, issuing and cancelling an invoice.
 *
 * The create route, the edit route and sales-order invoicing all go through
 * here, so an invoice is priced, numbered, taken out of stock and posted to
 * the ledger the same way whichever screen raised it.
 *
 * Issuing is the moment that matters: a draft is a scratch pad; an issued
 * invoice has a number from the counter, its goods have left stock batch by
 * batch, and its sales voucher is in the books. After that it can be
 * cancelled (stock back, voucher reversed), corrected with a credit or debit
 * note, or altered in place (alterInvoice): the owner's explicit choice, like
 * altering a voucher in Tally, with the previous version kept on file.
 */
import { postSalesVoucherFromInvoice, reverseVoucher } from '../accounting/voucherEngine';
import { postToLedger } from '../accounting/postingBridge';
import {
    sanitizeInvoiceLines, priceInvoice, pricingInputs, sanitizePrintOptions, sellerSnapshot,
    nextDocumentNumber, resolveIssueWarehouse, planInvoiceStock, writeInvoiceStock, reverseInvoiceStock,
    invoiceStockOut, resolveInvoiceSettings,
} from './server';
import { loadInventorySettings } from '../inventory/stockServer';
import { sanitizeMultiline } from './settings';
import { sellerInfoOf } from '../address';

const s = (v, max = 200) => String(v ?? '').trim().slice(0, max);

export function sanitizeCustomer(c = {}) {
    return {
        name: s(c.name, 200),
        company: s(c.company, 200),
        phone: s(c.phone, 20),
        email: s(c.email, 200).toLowerCase(),
        address: s(c.address, 500),
        gstin: s(c.gstin, 15).toUpperCase(),
        drugLicenceNo: s(c.drugLicenceNo, 120),
        registrationNo: s(c.registrationNo, 60),
    };
}

export function sanitizeShipping(sa = {}) {
    return {
        sameAsBilling: sa?.sameAsBilling !== false,
        name: s(sa?.name, 200),
        address: s(sa?.address, 500),
        gstin: s(sa?.gstin, 15).toUpperCase(),
    };
}

export function sanitizeOrderReferences(or = {}) {
    const keys = ['deliveryNote', 'termsOfPayment', 'suppliersRef', 'otherReference', 'buyersOrderNo', 'despatchDocumentNo',
        'despatchedThrough', 'destination', 'eWayBillNo', 'termsOfDelivery', 'deliveryContactPerson'];
    const out = {};
    for (const k of keys) out[k] = s(or?.[k], 200);
    out.buyersOrderDate = s(or?.buyersOrderDate, 50);
    out.deliveryContactNumber = s(or?.deliveryContactNumber, 50);
    return out;
}

const sanitizePairs = (list, max) => (Array.isArray(list) ? list : []).slice(0, max)
    .map(f => ({ label: s(f?.label, 80), value: s(f?.value, 300) }))
    .filter(f => f.label || f.value);

/*
 * sellerInfoOf lives in lib/cloud/address.js, beside postalAddressText, so the
 * address a server-made invoice stores is the same two lines the form shows
 * and so the invoice check can test it without loading the database layer.
 */
export { sellerInfoOf };

/** Everything about a document except its number, money and stock, from a request body. */
export function composeFields(body, settings) {
    const print = sanitizePrintOptions(body, settings);
    return {
        customer: sanitizeCustomer(body.customer),
        shippingAddress: sanitizeShipping(body.shippingAddress),
        orderReferences: sanitizeOrderReferences(body.orderReferences),
        termsList: (Array.isArray(body.termsList) ? body.termsList : []).slice(0, 30).map(t => ({ key: s(t?.key, 100), value: s(t?.value, 500) })),
        notes: s(body.notes, 2000),
        // Plain-text terms as typed on the invoice; a document made without
        // the form (sales order, recurring) takes the tenant's default.
        termsText: typeof body.termsText === 'string' ? sanitizeMultiline(body.termsText, 2000) : (settings?.terms || ''),
        fullTC: s(body.fullTC, 10000),
        currency: s(body.currency || 'INR', 5),
        validity: s(body.validity, 50),
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        hideDocumentDetails: !!body.hideDocumentDetails,
        sellerCustomFields: sanitizePairs(body.sellerCustomFields, 12),
        customerCustomFields: sanitizePairs(body.customerCustomFields, 12),
        version: body.version === 'v2' ? 'v2' : 'v1',
        placeOfSupplyInput: s(body.placeOfSupply, 40),
        ...print,
    };
}

/**
 * Prepares an invoice for issue or for saving as a draft: lines cleaned, the
 * stock plan made (when issuing and the company issues stock on invoice),
 * every amount recomputed. Nothing is written.
 *
 * Returns { error, status } or { lines, money, stockPlan, warehouse }.
 */
export async function prepareMoney(db, { tenant, settings, body, rawLines, issuing, docType, returning = [] }) {
    let lines = sanitizeInvoiceLines(rawLines);
    if (!lines.length) return { error: 'Add at least one line with a product.', status: 400 };
    if (lines.some(l => !(l.qty > 0) && !(l.freeQty > 0))) return { error: 'Every line needs a quantity.', status: 400 };

    let stockPlan = null;
    let warehouse = null;
    if (issuing && docType === 'Invoice' && settings.issueStockOnInvoice && !body.skipStock) {
        warehouse = await resolveIssueWarehouse(db, tenant.tenantId, body.warehouseId);
        if (!warehouse) return { error: 'Choose the warehouse this invoice is issued from.', status: 400 };
        const inv = await loadInventorySettings(db, tenant.tenantId);
        stockPlan = await planInvoiceStock(db, tenant.tenantId, lines, warehouse, inv, { returning });
        if (stockPlan.errors.length) {
            return { error: `Not enough stock to issue this invoice. ${stockPlan.errors.join('; ')}.`, status: 400 };
        }
        lines = stockPlan.lines;
    }
    const money = priceInvoice({
        lines,
        ...pricingInputs({ ...body, placeOfSupply: body.placeOfSupply }, tenant),
        roundOff: settings.roundOff,
    });
    return { lines: money.lineItems, money, stockPlan, warehouse };
}

/**
 * After the issued invoice is stored: its stock moves, then its sales
 * voucher. Each outcome is stamped on the document. Returns warnings, if any.
 */
export async function completeIssue(db, { tenant, user, docId, doc, stockPlan, warehouse }) {
    const warnings = [];
    if (stockPlan && warehouse) {
        try {
            const rows = await writeInvoiceStock(db, { tenantId: tenant.tenantId, user, doc, documentId: docId, warehouse, moves: stockPlan.moves });
            await db.collection('tenant_documents').updateOne({ _id: docId }, {
                $set: { stockIssue: { status: 'issued', warehouseId: String(warehouse._id), warehouseName: warehouse.name, moves: rows.length, at: new Date() } },
            });
        } catch (err) {
            console.error('[invoice] stock issue failed', docId, err);
            await db.collection('tenant_documents').updateOne({ _id: docId }, { $set: { stockIssue: { status: 'failed', error: String(err?.message || err).slice(0, 300), at: new Date() } } });
            warnings.push('The invoice was saved but its stock could not be issued. Check Inventory.');
        }
    }
    if (doc.docType === 'Invoice') {
        const posted = await postToLedger(db, {
            tenantId: tenant.tenantId, collection: 'tenant_documents', documentId: docId, label: 'invoice',
        }, () => postSalesVoucherFromInvoice(db, tenant.tenantId, { ...doc, _id: docId }, user.username || user.email || user.sub));
        if (!posted.ok) warnings.push('The invoice was saved but could not be posted to the ledger. It is on the unposted list in Accounting.');
    }
    return warnings;
}

/** The number an issued document gets. Calendar-format companies may still type their own. */
export async function numberFor(db, { tenant, settings, docType, requested, date = new Date() }) {
    const typed = s(requested, 100);
    if (settings.numbering !== 'fy' && typed) return typed;
    return nextDocumentNumber(db, tenant, docType, { date, numbering: settings.numbering });
}

/**
 * Cancels an issued invoice: its goods go back into stock batch for batch,
 * its sales voucher is reversed, and it stays on file marked cancelled so the
 * number series has no gap. Refused once money or a note is recorded against
 * it: those need a credit note instead.
 */
export async function cancelInvoice(db, { tenant, user, doc, reason }) {
    if (doc.docType !== 'Invoice') return { error: 'Only invoices can be cancelled.', status: 400 };
    if (doc.status === 'draft') return { error: 'A draft can be deleted rather than cancelled.', status: 400 };
    if (doc.status === 'cancelled') return { error: 'This invoice is already cancelled.', status: 400 };
    const id = String(doc._id);
    const [paid, notes] = await Promise.all([
        db.collection('erp_payments').countDocuments({ tenantId: tenant.tenantId, documentId: id }),
        db.collection('tenant_documents').countDocuments({ tenantId: tenant.tenantId, linkedInvoiceId: id, docType: { $in: ['CreditNote', 'DebitNote'] } }),
    ]);
    if (paid) return { error: 'A payment is recorded against this invoice. Issue a credit note instead of cancelling it.', status: 409 };
    if (notes) return { error: 'A credit or debit note exists against this invoice. Adjust it with another note instead of cancelling.', status: 409 };

    const why = s(reason, 300);
    if (!why) return { error: 'Give a reason for cancelling.', status: 400 };

    const returned = await reverseInvoiceStock(db, { tenantId: tenant.tenantId, user, doc, reason: why });
    let reversal = null;
    if (doc.ledgerPosting?.status === 'posted' && doc.ledgerPosting.voucherId) {
        reversal = await reverseVoucher(db, tenant.tenantId, doc.ledgerPosting.voucherId, `Invoice ${doc.docNumber} cancelled: ${why}`, user.username || user.email || user.sub);
    }
    await db.collection('tenant_documents').updateOne({ _id: doc._id, tenantId: tenant.tenantId }, {
        $set: {
            status: 'cancelled',
            cancelledAt: new Date(),
            cancelledBy: user.email || user.username || '',
            cancelReason: why,
            ...(returned.length ? { 'stockIssue.status': 'returned', 'stockIssue.returnedMoves': returned.length } : {}),
            ...(reversal ? { 'ledgerPosting.reversalVoucherId': String(reversal._id), 'ledgerPosting.reversalVoucherNumber': reversal.voucherNumber } : {}),
            updatedAt: new Date(),
        },
    });
    return { ok: true, stockReturned: returned.length, reversed: !!reversal };
}

export const REVISIONS = 'tenant_document_revisions';

// What a revision keeps: everything that prints or posts, not the images.
const REVISION_KEYS = [
    'customer', 'shippingAddress', 'orderReferences', 'lineItems', 'taxSlabs', 'calcVersion', 'currency',
    'grossTotal', 'lineDiscountTotal', 'subtotal', 'taxType', 'interState', 'placeOfSupply', 'placeOfSupplyLabel',
    'taxAmount', 'cgstTotal', 'sgstTotal', 'igstTotal', 'totalTaxable', 'discountRate', 'discountType',
    'discountFlatValue', 'discountAmount', 'freightAmount', 'freightTaxRate', 'freightTax', 'grandTotal', 'roundOff',
    'totalQty', 'totalFreeQty', 'billType', 'paperSize', 'printLayout', 'columns', 'notes', 'termsText', 'dueDate',
    'warehouseId', 'stockIssue', 'ledgerPosting', 'issuedAt', 'revision', 'alteredAt', 'alteredBy',
];

/**
 * Alters an issued invoice in place, at the owner's explicit request.
 *
 * Same number, same date, same payments. In order:
 *   1. the new lines are priced and their stock planned as if this
 *      invoice's own goods were already back on the shelf, so nothing is
 *      written if the new version cannot be issued;
 *   2. the version being replaced is copied to tenant_document_revisions;
 *   3. its goods go back into stock and its sales voucher is reversed;
 *   4. the new version is stored, its goods issued and a fresh voucher
 *      posted (keyed by version, so it is not mistaken for the old one).
 * Payments stay linked by documentId and "paid" is recomputed from them.
 * Refused for a cancelled invoice, and while a credit or debit note is held
 * against it, since the note was raised against the old figures.
 */
export async function alterInvoice(db, { tenant, settings, user, existing, body }) {
    if (existing.docType !== 'Invoice' || existing.status === 'draft') return { error: 'Only an issued invoice is altered this way.', status: 400 };
    if (existing.status === 'cancelled') return { error: 'A cancelled invoice cannot be altered.', status: 409 };
    const id = String(existing._id);
    const notes = await db.collection('tenant_documents').countDocuments({ tenantId: tenant.tenantId, linkedInvoiceId: id, docType: { $in: ['CreditNote', 'DebitNote'] } });
    if (notes) return { error: 'A credit or debit note is held against this invoice. Adjust it with another note instead.', status: 409 };

    // The number and the status never change here; everything else may.
    const source = { ...existing, ...body, docNumber: existing.docNumber, status: existing.status, docType: 'Invoice' };
    const stockWasIssued = existing.stockIssue?.status === 'issued';
    const held = stockWasIssued ? await invoiceStockOut(db, { tenantId: tenant.tenantId, documentId: id }) : [];
    const fields = composeFields(source, settings);
    const prepared = await prepareMoney(db, {
        tenant, settings,
        body: { ...source, skipStock: !stockWasIssued, warehouseId: body.warehouseId || existing.stockIssue?.warehouseId || existing.warehouseId },
        rawLines: source.lineItems, issuing: true, docType: 'Invoice', returning: held,
    });
    if (prepared.error) return { error: prepared.error, status: prepared.status || 400 };
    const { money, stockPlan, warehouse } = prepared;

    const by = user.email || user.username || '';
    const revision = (Number(existing.revision) || 0) + 1;
    const snapshot = {};
    for (const k of REVISION_KEYS) if (existing[k] !== undefined) snapshot[k] = existing[k];
    await db.collection(REVISIONS).insertOne({
        tenantId: tenant.tenantId, documentId: id, docNumber: existing.docNumber,
        version: revision, replacedAt: new Date(), replacedBy: by, snapshot,
    });

    if (stockWasIssued) await reverseInvoiceStock(db, { tenantId: tenant.tenantId, user, doc: existing, kind: 'alter' });
    if (existing.ledgerPosting?.status === 'posted' && existing.ledgerPosting.voucherId) {
        await reverseVoucher(db, tenant.tenantId, existing.ledgerPosting.voucherId, `Invoice ${existing.docNumber} altered (version ${revision + 1})`, user.username || by || user.sub);
    }

    const { placeOfSupplyInput, ...rest } = fields;
    const update = {
        ...rest,
        ...money,
        docNumber: existing.docNumber,
        status: existing.status,
        warehouseId: warehouse ? String(warehouse._id) : (existing.warehouseId || null),
        revision,
        alteredAt: new Date(),
        alteredBy: by,
        updatedAt: new Date(),
    };
    if (stockWasIssued) update.stockIssue = { status: 'pending', at: new Date() };
    await db.collection('tenant_documents').updateOne({ _id: existing._id, tenantId: tenant.tenantId }, { $set: update });

    const warnings = await completeIssue(db, { tenant, user, docId: existing._id, doc: { ...existing, ...update }, stockPlan: stockWasIssued ? stockPlan : null, warehouse });
    return { ok: true, revision, grandTotal: update.grandTotal, previousTotal: existing.grandTotal, warnings };
}

export { resolveInvoiceSettings, sellerSnapshot };
