import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import crypto from 'crypto';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { sanitizeStr, sanitizeNum, validateStatusTransition, generateErpNumber } from '@/lib/erpHelpers';
import { permissionDenied } from '@/lib/permissions';
import { formatExpiry } from '@/lib/cloud/inventory/batches';
import { loadInventorySettings, planFulfilment } from '@/lib/cloud/inventory/stockServer';
import { resolveInvoiceSettings } from '@/lib/cloud/invoice/settings';
import { composeFields, prepareMoney, completeIssue, numberFor, sellerInfoOf, sellerSnapshot } from '@/lib/cloud/invoice/issue';
import { toBaseQty } from '@/lib/cloud/inventory/units';

export const dynamic = 'force-dynamic';

export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'crm');
        if (denied) return denied;

        const { id } = await context.params;
        const db = await getCloudDb();
        const order = await db.collection('erp_sales_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!order) return NextResponse.json({ error: 'Sales Order not found.' }, { status: 404 });
        return NextResponse.json({ order: { ...order, _id: order._id.toString() } });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/sales/orders/[id]') }, { status: 500 });
    }
}

/**
 * PUT /api/cloud/erp/sales/orders/[id]
 * Handles field edits (draft only) and the status workflow:
 *   confirmed → fulfilled: auto-deducts stock (matched by product name against the
 *     Items catalog, same approach as Phase 7a's PO-receive auto-link, mirrored in reverse).
 *   fulfilled → invoiced: generates the real Invoice document from the SO's line items -
 *     this is the "Sales Order → Invoice" half of the Quote → SO → Invoice chain.
 */
export async function PUT(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'crm');
        if (denied) return denied;

        const { id } = await context.params;
        const body = await req.json();
        const db = await getCloudDb();

        const existing = await db.collection('erp_sales_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!existing) return NextResponse.json({ error: 'Sales Order not found.' }, { status: 404 });

        const update = { updatedAt: new Date() };
        const historyPush = [];

        // Expected/delivery date is editable regardless of status (draft or
        // confirmed) - it's what drives the Calendar's sales_order event source.
        if (body.expectedDate !== undefined) {
            update.expectedDate = body.expectedDate ? new Date(body.expectedDate) : null;
        }

        if (body.status !== undefined && body.status !== existing.status) {
            const transition = validateStatusTransition('salesOrder', existing.status, body.status);
            if (!transition.valid) return NextResponse.json({ error: transition.error }, { status: 400 });
            update.status = body.status;
            historyPush.push({ action: 'status_change', message: `Status: ${existing.status} → ${body.status}`, at: new Date(), by: user.email });

            if (body.status === 'fulfilled') {
                const warehouseId = sanitizeStr(body.warehouseId, 100);
                if (!warehouseId || !ObjectId.isValid(warehouseId)) {
                    return NextResponse.json({ error: 'A warehouse must be selected to fulfill from.' }, { status: 400 });
                }
                const warehouse = await db.collection('erp_warehouses').findOne({ tenantId: user.tenantId, _id: new ObjectId(warehouseId) });
                if (!warehouse) return NextResponse.json({ error: 'Warehouse not found.' }, { status: 404 });

                /*
                 * With batch tracking on, each line is issued from batches,
                 * earliest expiry first (planFulfilment), and the batches are
                 * written onto the order's lines so the invoice generated from
                 * it prints them. A line that cannot be covered from unexpired
                 * stock refuses the whole fulfilment: nothing is deducted.
                 */
                const settings = await loadInventorySettings(db, user.tenantId);
                if (settings.batchTracking) {
                    const plan = await planFulfilment(db, user.tenantId, existing.lineItems, warehouseId, settings);
                    if (plan.shortfall) {
                        const short = plan.lines.filter(l => l.shortfall > 0)
                            .map(l => `${l.product}: ${l.qty - l.shortfall} of ${l.qty} available${l.expiredQty ? ` (${l.expiredQty} expired)` : ''}`);
                        return NextResponse.json({ error: `Not enough stock in ${warehouse.name}. ${short.join('; ')}.` }, { status: 400 });
                    }
                    const moves = [];
                    const unmatched = [];
                    for (const l of plan.lines) {
                        if (!l.itemId || !l.qty) { if (l.product) unmatched.push(l.product); continue; }
                        for (const a of l.allocations) {
                            moves.push({
                                tenantId: user.tenantId,
                                moveNumber: await generateErpNumber(user.tenantId, 'stockMove'),
                                itemId: l.itemId,
                                warehouseId,
                                type: 'out',
                                qty: a.baseQty ?? a.qty,
                                batchNo: a.batchNo,
                                expiryDate: a.expiryDate,
                                reference: existing.soNumber,
                                notes: `Auto-fulfilled from Sales Order ${existing.soNumber}`,
                                by: user.email,
                                createdAt: new Date(),
                            });
                        }
                    }
                    if (moves.length) await db.collection('erp_stock_moves').insertMany(moves);
                    update.lineItems = (existing.lineItems || []).map((line, i) => {
                        const l = plan.lines[i];
                        return l?.allocations?.length
                            ? { ...line, batches: l.allocations.map(a => ({ batchNo: a.batchNo, expiryDate: a.expiryDate, qty: a.qty })) }
                            : line;
                    });
                    historyPush.push({
                        action: 'stock_fulfilled',
                        message: moves.length
                            ? `Issued ${moves.length} batch line(s) from ${warehouse.name}: ${moves.map(m => `${m.batchNo || 'no batch'}${m.expiryDate ? ` exp ${formatExpiry(m.expiryDate)}` : ''} x${m.qty}`).join('; ')}${unmatched.length ? ` (${unmatched.length} unmatched: ${unmatched.join(', ')})` : ''}`
                            : `No catalog matches found - nothing auto-deducted${unmatched.length ? ` (${unmatched.join(', ')})` : ''}`,
                        at: new Date(),
                        by: user.email,
                    });
                } else {
                    const catalog = await db.collection('tenant_products').find({ tenantId: user.tenantId }).toArray();
                    const byName = new Map(catalog.map(p => [p.name.trim().toLowerCase(), p]));

                    const moves = [];
                    const unmatched = [];
                    for (const line of existing.lineItems || []) {
                        const item = byName.get(String(line.product || '').trim().toLowerCase());
                        if (!item || !line.qty) { if (line.product) unmatched.push(line.product); continue; }
                        moves.push({
                            tenantId: user.tenantId,
                            moveNumber: await generateErpNumber(user.tenantId, 'stockMove'),
                            itemId: item.itemId,
                            warehouseId,
                            type: 'out',
                            qty: toBaseQty(item, Math.abs(line.qty), line.unit),
                            reference: existing.soNumber,
                            notes: `Auto-fulfilled from Sales Order ${existing.soNumber}`,
                            by: user.email,
                            createdAt: new Date(),
                        });
                    }
                    if (moves.length) await db.collection('erp_stock_moves').insertMany(moves);

                    historyPush.push({
                        action: 'stock_fulfilled',
                        message: moves.length
                            ? `Deducted stock for ${moves.length} line item(s) from ${warehouse.name}${unmatched.length ? ` (${unmatched.length} unmatched: ${unmatched.join(', ')})` : ''}`
                            : `No catalog matches found - nothing auto-deducted${unmatched.length ? ` (${unmatched.join(', ')})` : ''}`,
                        at: new Date(),
                        by: user.email,
                    });
                }
            }

            if (body.status === 'invoiced') {
                /*
                 * The invoice for a fulfilled order is priced, numbered and posted
                 * exactly like one raised from the invoice screen (lib/cloud/
                 * invoice). Its goods already left stock at fulfilment, with the
                 * batches written onto the order lines, so it does not issue
                 * stock again (skipStock) - it carries those batches instead.
                 */
                const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
                const settings = resolveInvoiceSettings(tenant);
                const lines = (existing.lineItems || []).flatMap(line => {
                    const batches = Array.isArray(line.batches) ? line.batches.filter(bt => bt.qty > 0) : [];
                    if (batches.length <= 1) {
                        const only = batches[0];
                        return [{ ...line, batches: undefined, batchNo: only?.batchNo || null, expiryDate: only?.expiryDate || null }];
                    }
                    // One invoice line per batch, the same shape as a direct invoice.
                    return batches.map(bt => ({ ...line, batches: undefined, qty: bt.qty, batchNo: bt.batchNo || null, expiryDate: bt.expiryDate || null }));
                });
                const source = {
                    docType: 'Invoice',
                    customer: existing.customer,
                    lineItems: lines,
                    currency: existing.currency,
                    notes: existing.notes,
                    orderReferences: { buyersOrderNo: existing.soNumber },
                    discountType: 'percent',
                    discountRate: 0,
                    skipStock: true,
                };
                const prepared = await prepareMoney(db, { tenant, settings, body: source, rawLines: lines, issuing: true, docType: 'Invoice' });
                if (prepared.error) return NextResponse.json({ error: prepared.error }, { status: prepared.status || 400 });
                const docNumber = await numberFor(db, { tenant, settings, docType: 'Invoice' });
                const { placeOfSupplyInput, ...fields } = composeFields(source, settings);

                const invoiceDoc = {
                    tenantId: user.tenantId,
                    businessName: tenant?.businessName,
                    brandColor: tenant?.branding?.customHexColor || '#4A1088',
                    docType: 'Invoice',
                    docNumber,
                    secretKey: crypto.randomBytes(10).toString('hex'),
                    status: 'sent',
                    templateId: null,
                    templateConfig: null,
                    ...fields,
                    ...prepared.money,
                    issuedAt: new Date(),
                    salesOrderId: String(existing._id),
                    stockIssue: { status: 'issued_by_sales_order', salesOrder: existing.soNumber },
                    ...sellerSnapshot(tenant, settings),
                    brandLogo: tenant?.branding?.brandLogo || '',
                    signatoryImage: tenant?.branding?.signatoryImage || '',
                    letterheadPage1: tenant?.branding?.letterheadPage1 || '',
                    letterheadPage2: tenant?.branding?.letterheadPage2 || '',
                    useUploadedLetterhead: tenant?.branding?.useUploadedLetterhead || false,
                    // The seller's taglines (licence numbers and the like) print
                    // under the business name, same as an invoice made by hand.
                    companyTag1: tenant?.companyTag1 || '',
                    companyTag2: tenant?.companyTag2 || '',
                    companyTag3: tenant?.companyTag3 || '',
                    sellerInfo: sellerInfoOf(tenant),
                    createdAt: new Date(),
                    updatedAt: new Date(),
                };

                const invResult = await db.collection('tenant_documents').insertOne(invoiceDoc);
                // The sales voucher, as for any issued invoice.
                await completeIssue(db, { tenant, user, docId: invResult.insertedId, doc: invoiceDoc, stockPlan: null, warehouse: null });
                update.invoiceDocumentId = invResult.insertedId.toString();
                update.invoiceDocNumber = docNumber;

                historyPush.push({ action: 'invoiced', message: `Invoice ${docNumber} generated`, at: new Date(), by: user.email });
            }
        }

        if (existing.status === 'draft' && (body.status === undefined || body.status === 'draft')) {
            if (body.lineItems !== undefined) {
                update.lineItems = (body.lineItems || []).slice(0, 50).map(item => ({
                    product: sanitizeStr(item.product, 200),
                    description: sanitizeStr(item.description, 500),
                    hsnCode: sanitizeStr(item.hsnCode, 20),
                    qty: sanitizeNum(item.qty, 1),
                    unit: sanitizeStr(item.unit || 'Nos', 20),
                    unitPrice: sanitizeNum(item.unitPrice),
                    taxRate: sanitizeNum(item.taxRate),
                    totalPrice: sanitizeNum(item.qty, 1) * sanitizeNum(item.unitPrice),
                }));
                update.subtotal = update.lineItems.reduce((s, i) => s + i.totalPrice, 0);
                update.taxAmount = update.lineItems.reduce((s, i) => s + (i.totalPrice * i.taxRate / 100), 0);
                update.grandTotal = update.subtotal + update.taxAmount;
            }
            if (body.notes !== undefined) update.notes = sanitizeStr(body.notes, 2000);
        }

        const ops = { $set: update };
        if (historyPush.length) ops.$push = { history: { $each: historyPush } };

        await db.collection('erp_sales_orders').updateOne({ _id: new ObjectId(id), tenantId: user.tenantId }, ops);
        return NextResponse.json({ success: true, invoiceDocNumber: update.invoiceDocNumber || existing.invoiceDocNumber });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/erp/sales/orders/[id]') }, { status: 500 });
    }
}

export async function DELETE(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'crm');
        if (denied) return denied;

        const { id } = await context.params;
        const db = await getCloudDb();

        const existing = await db.collection('erp_sales_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!existing) return NextResponse.json({ error: 'Sales Order not found.' }, { status: 404 });
        if (existing.status !== 'draft' && existing.status !== 'cancelled') {
            return NextResponse.json({ error: 'Only draft or cancelled Sales Orders can be deleted.' }, { status: 400 });
        }

        await db.collection('erp_sales_orders').deleteOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/erp/sales/orders/[id]') }, { status: 500 });
    }
}
