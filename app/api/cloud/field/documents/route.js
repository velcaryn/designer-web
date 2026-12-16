import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey } from '@/lib/cloud/field/geo';
import { sanitizeNotes, formatRupees, missingQuotePrices, unpricedQuoteMessage, repPrice, OPEN_QUOTE_LABEL } from '@/lib/cloud/field/constants';
import { VISITS, visitableClient } from '@/lib/cloud/field/server';
import { createDocument, createdByOf } from '@/lib/cloud/invoice/create';
import { unitChoices, perLineUnit } from '@/lib/cloud/inventory/units';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/** A document as the rep's Sell tab shows it. */
function publicDoc(d) {
    const issued = d.status !== 'draft' && d.docNumber && d.secretKey;
    return {
        _id: String(d._id), docType: d.docType, docNumber: d.docNumber || null, status: d.status,
        approval: d.approval?.status || null, sentBackNote: d.approval?.note || '',
        customer: d.customer?.name || '', openQuote: !!d.openQuote, grandTotal: d.grandTotal || 0, lines: (d.lineItems || []).length,
        visitId: d.visitId || null, createdAt: d.createdAt, issuedAt: d.issuedAt || null,
        link: issued ? `/cloud/doc/${encodeURIComponent(d.docNumber)}/${d.secretKey}` : null,
        pdf: issued ? `/api/cloud/documents/${d._id}/pdf?key=${d.secretKey}` : null,
    };
}

/** GET /api/cloud/field/documents - the quotes and invoices this rep made, newest first. */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const docs = await db.collection('tenant_documents').find(
            { tenantId: user.tenantId, 'createdBy.employeeId': employeeId, 'createdBy.via': 'field' },
            { projection: { docType: 1, docNumber: 1, status: 1, approval: 1, customer: 1, openQuote: 1, grandTotal: 1, lineItems: 1, visitId: 1, createdAt: 1, issuedAt: 1, secretKey: 1 } },
        ).sort({ createdAt: -1 }).limit(100).toArray();
        return NextResponse.json({ documents: docs.map(publicDoc) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/documents') }, { status: 500 });
    }
}

/**
 * POST /api/cloud/field/documents
 *   { docType: 'Quote' | 'Invoice', clientId | openQuote: true, visitId?,
 *     lines: [{ itemId, qty, unit, price? }], notes? }
 *
 * The records decide everything but the selling price: the customer's name,
 * address, GSTIN and licences from the client record; each line's name, HSN,
 * MRP and GST from the catalog. The price is the list price unless the rep
 * typed one (per the line's unit, before GST), which is checked by repPrice()
 * and recorded on the document as repPrices, with the list price beside it,
 * so the office sees every price a rep set. Then it goes through the same
 * create path as the dashboard.
 *
 * A quote is issued and numbered at once. With openQuote and no customer it
 * is addressed to nobody: the company's details, the items and the prices.
 * An invoice is saved as a draft waiting for an admin's approval: no number,
 * no stock out, no voucher until an admin issues it from Documents.
 */
export async function POST(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const tenantId = user.tenantId;
        const body = await req.json().catch(() => ({}));
        const docType = body.docType === 'Invoice' ? 'Invoice' : 'Quote';

        // A quote may go to nobody in particular; an invoice always has a buyer.
        const openQuote = docType === 'Quote' && !body.clientId && body.openQuote === true;
        const client = openQuote ? null : await visitableClient(db, tenantId, body.clientId);
        if (!openQuote && !client) return NextResponse.json({ error: docType === 'Invoice' ? 'An invoice needs a customer. Choose one.' : 'Choose a customer, or make it an open quote.' }, { status: 400 });

        let visit = null;
        if (body.visitId) {
            visit = await ownVisit(db, ctx, body.visitId);
            if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
            if (visit.date !== istDayKey()) visit = null;
        }

        const raw = Array.isArray(body.lines) ? body.lines.slice(0, 60) : [];
        const ids = [...new Set(raw.map(l => String(l?.itemId || '')).filter(Boolean))];
        const items = ids.length ? await db.collection('tenant_products').find({ tenantId, itemId: { $in: ids } }).toArray() : [];
        const byId = new Map(items.map(i => [i.itemId, i]));
        const lineItems = [];
        const repPrices = [];
        for (const l of raw) {
            const item = byId.get(String(l?.itemId || ''));
            if (!item) return NextResponse.json({ error: 'An item on this order is no longer in the catalog.' }, { status: 400 });
            const qty = Number(l.qty);
            if (!Number.isFinite(qty) || qty <= 0 || qty > 1000000) return NextResponse.json({ error: `Enter a quantity for ${item.name}.` }, { status: 400 });
            const units = unitChoices(item);
            const unit = units.includes(l.unit) ? l.unit : units[0];
            const listPrice = perLineUnit(item, item.defaultUnitPrice, unit);
            const typed = repPrice(l.price);
            if (typed.given && typed.value === null) return NextResponse.json({ error: `Check the price of ${item.name}: enter an amount above zero.` }, { status: 400 });
            const unitPrice = typed.given ? typed.value : listPrice;
            if (typed.given && Math.abs(unitPrice - listPrice) >= 0.005) {
                repPrices.push({ itemId: item.itemId, product: item.name, unit, listPrice: Math.round(listPrice * 100) / 100, price: unitPrice });
            }
            lineItems.push({
                itemId: item.itemId, product: item.name, hsnCode: item.hsnCode || '', manufacturer: item.manufacturer || '', pack: item.pack || '',
                qty: Math.round(qty * 1000) / 1000, unit,
                unitPrice,
                mrp: perLineUnit(item, item.mrp, unit),
                taxRate: Number.isFinite(Number(item.taxRate)) ? Number(item.taxRate) : 18,
            });
        }
        if (!lineItems.length) return NextResponse.json({ error: 'Add at least one item.' }, { status: 400 });
        const unpriced = missingQuotePrices(docType, lineItems.map(x => ({ name: x.product, price: x.unitPrice })));
        if (unpriced.length) return NextResponse.json({ error: unpricedQuoteMessage(unpriced), code: 'no_price' }, { status: 400 });
        const unpricedCount = lineItems.filter(x => !(x.unitPrice > 0)).length;

        const tenant = await db.collection('tenants').findOne({ tenantId });
        if (!tenant) return NextResponse.json({ error: 'Workspace not found.' }, { status: 404 });

        const requestBody = {
            version: 'v2',
            docType,
            status: docType === 'Invoice' ? 'draft' : 'sent',
            customer: client ? {
                name: client.name, company: client.company || '', phone: client.phone || '', email: client.email || '',
                address: client.address || '', gstin: client.gstin || '', drugLicenceNo: client.drugLicenceNo || '', registrationNo: client.registrationNo || '',
            } : {},
            shippingAddress: { sameAsBilling: true },
            lineItems,
            notes: sanitizeNotes(body.notes),
        };
        const extra = {
            clientId: client ? String(client._id) : null,
            ...(openQuote ? { openQuote: true } : {}),
            ...(repPrices.length ? { repPrices } : {}),
            visitId: visit ? String(visit._id) : null,
            ...(docType === 'Invoice' ? { approval: { status: 'pending', requestedAt: new Date(), requestedBy: createdByOf(user, 'field') } } : {}),
        };
        const made = await createDocument(db, { user, tenant, body: requestBody, extra, via: 'field' });
        if (made.error) return NextResponse.json({ error: made.error }, { status: made.status || 400 });
        const doc = made.doc;

        if (visit) {
            await db.collection(VISITS).updateOne({ _id: visit._id }, {
                $push: { documents: { docId: String(doc._id), docType, docNumber: doc.docNumber || null, grandTotal: doc.grandTotal, status: docType === 'Invoice' ? 'pending' : 'sent', at: new Date() } },
                $set: { updatedAt: new Date() },
            });
        }
        // Prices the rep set, in words the office can act on.
        const below = repPrices.filter(p => p.listPrice > 0 && p.price < p.listPrice).length;
        const priced = repPrices.length
            ? ` ${repPrices.length} price${repPrices.length === 1 ? '' : 's'} set by ${employee.name}${below ? `, ${below} below the list price` : ''}.`
            : '';
        if (docType === 'Invoice') {
            await notify(db, {
                tenantId, audience: 'admins', kind: 'invoice_pending',
                title: `🧾 ${employee.name} sent an invoice for approval`,
                body: `${client.name} · ${lineItems.length} item${lineItems.length === 1 ? '' : 's'} · ${unpricedCount ? `${unpricedCount} without a price, to set when you issue it` : formatRupees(doc.grandTotal)}.${priced} Open it in Documents to check and issue it.`,
                link: `/cloud/dashboard/documents?approval=pending`,
                refs: { documentId: String(doc._id), visitId: visit ? String(visit._id) : null, employeeId },
                actor: { employeeId, name: employee.name },
            }, { background: true });
        } else {
            await notify(db, {
                tenantId, audience: 'admins', kind: 'quote_sent',
                title: `📝 ${employee.name} sent quote ${doc.docNumber}`,
                body: `${client ? client.name : `${OPEN_QUOTE_LABEL}, no customer`} · ${lineItems.length} item${lineItems.length === 1 ? '' : 's'} · ${formatRupees(doc.grandTotal)}.${priced}`,
                link: `/cloud/doc/${encodeURIComponent(doc.docNumber)}/${doc.secretKey}`,
                refs: { documentId: String(doc._id), visitId: visit ? String(visit._id) : null, employeeId },
                actor: { employeeId, name: employee.name },
            }, { background: true });
        }
        return NextResponse.json({ success: true, document: publicDoc(doc) }, { status: 201 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/documents') }, { status: 500 });
    }
}
