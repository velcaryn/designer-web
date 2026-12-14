import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { sanitizeStr, sanitizeNum, validateStatusTransition, generateErpNumber } from '@/lib/erpHelpers';
import { permissionDenied, approvalBlocked } from '@/lib/permissions';
import { postPurchaseVoucher } from '@/lib/cloud/accounting/voucherEngine';
import { postToLedger } from '@/lib/cloud/accounting/postingBridge';
import { checkBatchMove, formatExpiry } from '@/lib/cloud/inventory/batches';
import { unitFactor } from '@/lib/cloud/inventory/units';
import { loadInventorySettings, loadBatchBalances, applyToBalances } from '@/lib/cloud/inventory/stockServer';

export const dynamic = 'force-dynamic';

export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'purchases');
        if (denied) return denied;
        const { id } = await context.params;
        const db = await getCloudDb();
        const order = await db.collection('erp_purchase_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!order) return NextResponse.json({ error: 'Purchase Order not found.' }, { status: 404 });
        return NextResponse.json({ order: { ...order, _id: order._id.toString() } });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/purchases/orders/[id]') }, { status: 500 });
    }
}

export async function PUT(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'purchases');
        if (denied) return denied;
        const { id } = await context.params;
        const body = await req.json();
        const db = await getCloudDb();

        const existing = await db.collection('erp_purchase_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!existing) return NextResponse.json({ error: 'Purchase Order not found.' }, { status: 404 });

        const update = { updatedAt: new Date() };
        const historyPush = [];

        // Status transition
        if (body.status !== undefined && body.status !== existing.status) {
            const transition = validateStatusTransition('purchaseOrder', existing.status, body.status);
            if (!transition.valid) return NextResponse.json({ error: transition.error }, { status: 400 });

            if (body.status === 'confirmed') {
                const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
                const blocked = approvalBlocked(user, tenant, 'po', existing.grandTotal);
                if (blocked) return blocked;
            }

            update.status = body.status;
            historyPush.push({
                action: 'status_change',
                message: `Status: ${existing.status} → ${body.status}`,
                at: new Date(),
                by: user.email,
            });

            // PO → Inventory auto-link: receiving a PO auto-generates a stock-in move
            // per line item, matched against the catalog by product name (PO line items
            // are free text, with no itemId reference) - lines that don't match an
            // existing catalog item are simply skipped, noted in the history entry.
            if (body.status === 'received') {
                const warehouseId = sanitizeStr(body.warehouseId, 100);
                if (!warehouseId || !ObjectId.isValid(warehouseId)) {
                    return NextResponse.json({ error: 'A warehouse must be selected to receive stock.' }, { status: 400 });
                }
                const warehouse = await db.collection('erp_warehouses').findOne({ tenantId: user.tenantId, _id: new ObjectId(warehouseId) });
                if (!warehouse) return NextResponse.json({ error: 'Warehouse not found.' }, { status: 404 });

                /*
                 * THE SUPPLIER'S BILL. Its number and date are what GSTR-2B
                 * shows, so the purchase is booked against them, not against
                 * our PO. Its net amount is what we owe: a supplier rounds to
                 * the rupee, and posting our unrounded PO total would leave
                 * their ledger a few paise short of every payment, for ever.
                 * The difference goes to Round Off, and only while it is under
                 * a rupee; anything larger means the bill and the PO disagree.
                 * All optional: without a net amount the PO total posts.
                 */
                const rawBill = body.supplierBill && typeof body.supplierBill === 'object' ? body.supplierBill : {};
                const supplierBill = {};
                const billNo = sanitizeStr(rawBill.number, 60);
                if (billNo) supplierBill.number = billNo;
                if (rawBill.date) {
                    const billDate = new Date(rawBill.date);
                    if (Number.isNaN(billDate.getTime())) return NextResponse.json({ error: "The supplier's bill date is not a valid date." }, { status: 400 });
                    if (billDate.getTime() > Date.now() + 36 * 3600e3) return NextResponse.json({ error: "The supplier's bill date is in the future." }, { status: 400 });
                    supplierBill.date = billDate;
                }
                if (rawBill.amount !== undefined && rawBill.amount !== null && rawBill.amount !== '') {
                    const billed = Math.round(Number(rawBill.amount) * 100);
                    if (!Number.isFinite(billed) || billed <= 0) return NextResponse.json({ error: "The supplier's net amount must be a positive number." }, { status: 400 });
                    const poPaise = Math.round(Number(existing.grandTotal || 0) * 100);
                    const diff = billed - poPaise;
                    if (Math.abs(diff) >= 100) {
                        return NextResponse.json({
                            error: `The bill's net amount (${(billed / 100).toFixed(2)}) differs from this PO (${(poPaise / 100).toFixed(2)}) by ${(Math.abs(diff) / 100).toFixed(2)}. Round off is under a rupee, so the PO does not match the bill: check its rates and quantities.`,
                        }, { status: 400 });
                    }
                    supplierBill.amount = billed / 100;
                    supplierBill.roundOff = diff / 100;
                }
                const receivedAt = new Date();
                update.receivedAt = receivedAt;
                if (Object.keys(supplierBill).length) update.supplierBill = supplierBill;

                const catalog = await db.collection('tenant_products').find({ tenantId: user.tenantId }).toArray();
                const byName = new Map(catalog.map(p => [p.name.trim().toLowerCase(), p]));

                /*
                 * BATCHES ON RECEIPT. With batch tracking on, every line that
                 * matches a catalog item must arrive with its batches:
                 * body.receipt = [{ lineIndex, batches: [{ batchNo, expiry, qty }] }].
                 * A line may come in as several batches (60 packs from two
                 * lots). Everything is checked before anything is written, so
                 * a bad batch on line 7 cannot leave lines 1 to 6 stocked.
                 * The received quantity may differ from the ordered one (free
                 * goods, a short delivery); stock follows what actually came,
                 * and the history says so.
                 */
                const settings = await loadInventorySettings(db, user.tenantId);
                const receiptByLine = new Map(
                    (Array.isArray(body.receipt) ? body.receipt : [])
                        .map(r => [Number(r?.lineIndex), Array.isArray(r?.batches) ? r.batches.slice(0, 20) : []])
                );
                const lineItems = existing.lineItems || [];
                const matchedIds = lineItems
                    .map(l => byName.get(String(l.product || '').trim().toLowerCase())?.itemId)
                    .filter(Boolean);
                const balances = settings.batchTracking ? await loadBatchBalances(db, user.tenantId, matchedIds) : [];

                const planned = [];
                const unmatched = [];
                const receivedLines = [];
                const qtyNotes = [];
                for (const [index, line] of lineItems.entries()) {
                    const item = byName.get(String(line.product || '').trim().toLowerCase());
                    if (!item || !line.qty) { if (line.product) unmatched.push(line.product); receivedLines.push(line); continue; }
                    const base = {
                        tenantId: user.tenantId, itemId: item.itemId, warehouseId, type: 'in',
                        reference: existing.poNumber,
                        notes: `Auto-received from PO ${existing.poNumber}`,
                        by: user.email,
                    };

                    // Stock is counted in the item's base unit: a line ordered
                    // in boxes of 100 stocks 100 pieces a box.
                    const factor = unitFactor(item, line.unit);

                    if (!settings.batchTracking) {
                        planned.push({ ...base, qty: Math.round(Math.abs(line.qty) * factor * 1000) / 1000 });
                        receivedLines.push(line);
                        continue;
                    }

                    const batches = (receiptByLine.get(index) || []).filter(b => Number(b?.qty) > 0);
                    if (!batches.length) {
                        return NextResponse.json({ error: `Line ${index + 1} (${line.product}): enter the batch number${settings.expiryTracking ? ' and expiry' : ''} received.` }, { status: 400 });
                    }
                    const lineBatches = [];
                    for (const b of batches) {
                        const qty = Math.abs(Number(b.qty));
                        const baseQty = Math.round(qty * factor * 1000) / 1000;
                        const check = checkBatchMove({
                            settings, type: 'in', qty: baseQty, itemId: item.itemId, warehouseId,
                            batchNo: b.batchNo, expiry: b.expiry, balances,
                        });
                        if (check.error) return NextResponse.json({ error: `Line ${index + 1} (${line.product}): ${check.error}` }, { status: 400 });
                        // MRP is printed per batch on the pack, so it is recorded
                        // per batch here and carried onto every invoice line
                        // issued from this batch.
                        // It is entered per line unit, as the supplier's bill
                        // gives it (945.00 a box), and kept per base unit (9.45
                        // a piece) like every other price on the item.
                        const mrp = Math.round(Math.max(0, Number(b.mrp) || 0) * 100) / 100;
                        const baseMrp = Math.round((mrp / factor) * 10000) / 10000;
                        const move = { ...base, qty: baseQty, batchNo: check.batchNo, expiryDate: check.expiryDate, ...(baseMrp ? { mrp: baseMrp } : {}), ...(factor > 1 ? { lineUnit: line.unit, unitsPerPack: factor } : {}) };
                        applyToBalances(balances, move);
                        planned.push(move);
                        lineBatches.push({ batchNo: check.batchNo, expiryDate: check.expiryDate, qty, ...(mrp ? { mrp } : {}) });
                    }
                    const receivedQty = lineBatches.reduce((s, b) => s + b.qty, 0);
                    if (receivedQty !== Math.abs(line.qty)) qtyNotes.push(`${line.product}: received ${receivedQty} of ${Math.abs(line.qty)} ordered`);
                    receivedLines.push({ ...line, batches: lineBatches });
                }

                const moves = [];
                for (const p of planned) {
                    moves.push({ ...p, moveNumber: await generateErpNumber(user.tenantId, 'stockMove'), createdAt: new Date() });
                }
                if (moves.length) await db.collection('erp_stock_moves').insertMany(moves);
                if (settings.batchTracking) update.lineItems = receivedLines;

                /*
                 * POST THE PURCHASE VOUCHER.
                 *
                 * `received` is the right hook, not `confirmed`: an order that
                 * is merely agreed creates no liability, whereas goods arriving
                 * do. Dr Purchases + Input GST, Cr the vendor.
                 *
                 * Purchases could not post at all before this, and not for want
                 * of trying - there was no vendor-to-creditor sync, so the credit
                 * side of the entry had nowhere to go. syncVendorToCreditor is
                 * the missing mirror of syncClientToDebtor.
                 */
                const vendorDoc = await db.collection('erp_vendors').findOne({
                    tenantId: user.tenantId,
                    _id: ObjectId.isValid(existing.vendorId) ? new ObjectId(existing.vendorId) : null,
                }).catch(() => null);

                await postToLedger(db, {
                    tenantId: user.tenantId,
                    collection: 'erp_purchase_orders',
                    documentId: existing._id,
                    label: 'purchase order',
                }, () => postPurchaseVoucher(
                    db,
                    user.tenantId,
                    { ...existing, receivedAt, ...(update.supplierBill ? { supplierBill: update.supplierBill } : {}) },
                    vendorDoc || { name: existing.vendorName, _id: existing.vendorId },
                    user.username || user.email || user.sub
                ));

                const batchSummary = settings.batchTracking
                    ? moves.map(m => `${m.batchNo}${m.expiryDate ? ` exp ${formatExpiry(m.expiryDate)}` : ''} x${m.qty}`).join('; ')
                    : '';
                historyPush.push({
                    action: 'stock_received',
                    message: moves.length
                        ? `Stocked ${moves.length} ${settings.batchTracking ? 'batch' : 'line item'}(s) into ${warehouse.name}${unmatched.length ? ` (${unmatched.length} unmatched: ${unmatched.join(', ')})` : ''}${batchSummary ? `. Batches: ${batchSummary}` : ''}${qtyNotes.length ? `. ${qtyNotes.join('; ')}` : ''}`
                        : `No catalog matches found - nothing auto-stocked${unmatched.length ? ` (${unmatched.join(', ')})` : ''}`,
                    at: new Date(),
                    by: user.email,
                });
            }
        }

        // Field updates (only allowed on draft orders)
        if (existing.status === 'draft' || body.status === 'draft') {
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
            if (body.expectedDate !== undefined) update.expectedDate = body.expectedDate ? new Date(body.expectedDate) : null;
            if (body.shippingAddress !== undefined) update.shippingAddress = sanitizeStr(body.shippingAddress, 500);
        }

        const ops = { $set: update };
        if (historyPush.length > 0) ops.$push = { history: { $each: historyPush } };

        await db.collection('erp_purchase_orders').updateOne({ _id: new ObjectId(id), tenantId: user.tenantId }, ops);
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/erp/purchases/orders/[id]') }, { status: 500 });
    }
}

export async function DELETE(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'purchases');
        if (denied) return denied;
        const { id } = await context.params;
        const db = await getCloudDb();

        const existing = await db.collection('erp_purchase_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!existing) return NextResponse.json({ error: 'Purchase Order not found.' }, { status: 404 });
        if (existing.status !== 'draft' && existing.status !== 'cancelled') {
            return NextResponse.json({ error: 'Only draft or cancelled POs can be deleted.' }, { status: 400 });
        }

        await db.collection('erp_purchase_orders').deleteOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/erp/purchases/orders/[id]') }, { status: 500 });
    }
}
