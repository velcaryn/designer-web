/**
 * VelBiz Cloud - composing, issuing and cancelling an invoice.
 *
 * The create route, the edit route and sales-order invoicing all go through
 * here, so an invoice is priced, numbered, taken out of stock and posted to
 * the ledger the same way whichever screen raised it.
 *
 * Issuing is the moment that matters: a draft is a scratch pad; an issued
 * invoice has a number from the counter, its goods have left stock batch by
 * batch, and its sales voucher is in the books. After that it is locked: it
 * can be cancelled (stock back, voucher reversed) or corrected with a credit
 * or debit note, never edited.
 */
import { postSalesVoucherFromInvoice, reverseVoucher } from '../accounting/voucherEngine';
import { postToLedger } from '../accounting/postingBridge';
import {
    sanitizeInvoiceLines, priceInvoice, pricingInputs, sanitizePrintOptions, sellerSnapshot,
    nextDocumentNumber, resolveIssueWarehouse, planInvoiceStock, writeInvoiceStock, reverseInvoiceStock,
    resolveInvoiceSettings,
} from './server';
import { loadInventorySettings } from '../inventory/stockServer';
import { sanitizeMultiline } from './settings';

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

/** The company's own details, from the company record, never from the request. */
export function sellerInfoOf(tenant) {
    const a = tenant?.contact?.address;
    return {
        name: tenant?.businessName || '',
        address: a ? [a.line1, a.city, a.state].filter(Boolean).join(', ') + (a.pin ? ` - ${a.pin}` : '') : '',
        phone: tenant?.contact?.phone || '',
        email: tenant?.contact?.email || '',
        gstin: tenant?.contact?.gstin || '',
        state: a?.state || '',
    };
}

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
export async function prepareMoney(db, { tenant, settings, body, rawLines, issuing, docType }) {
    let lines = sanitizeInvoiceLines(rawLines);
    if (!lines.length) return { error: 'Add at least one line with a product.', status: 400 };
    if (lines.some(l => !(l.qty > 0) && !(l.freeQty > 0))) return { error: 'Every line needs a quantity.', status: 400 };

    let stockPlan = null;
    let warehouse = null;
    if (issuing && docType === 'Invoice' && settings.issueStockOnInvoice && !body.skipStock) {
        warehouse = await resolveIssueWarehouse(db, tenant.tenantId, body.warehouseId);
        if (!warehouse) return { error: 'Choose the warehouse this invoice is issued from.', status: 400 };
        const inv = await loadInventorySettings(db, tenant.tenantId);
        stockPlan = await planInvoiceStock(db, tenant.tenantId, lines, warehouse, inv);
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

export { resolveInvoiceSettings, sellerSnapshot };
