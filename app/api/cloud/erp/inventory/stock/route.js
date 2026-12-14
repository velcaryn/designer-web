import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { generateErpNumber, sanitizeStr, sanitizeNum } from '@/lib/erpHelpers';
import { permissionDenied } from '@/lib/permissions';
import { checkBatchMove, allocateFefo, expiryStatus, daysToExpiry, fefoOrder } from '@/lib/cloud/inventory/batches';
import { loadInventorySettings, loadBatchBalances, applyToBalances } from '@/lib/cloud/inventory/stockServer';

export const dynamic = 'force-dynamic';

const MOVE_TYPES = ['in', 'out', 'adjustment'];

/**
 * GET /api/cloud/erp/inventory/stock
 * Current stock-on-hand per item per warehouse, computed from the moves ledger
 * (the ledger is the source of truth - no separately-maintained running balance to drift out of sync).
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'inventory');
        if (denied) return denied;

        const db = await getCloudDb();
        const [moves, warehouses, items] = await Promise.all([
            db.collection('erp_stock_moves').find({ tenantId: user.tenantId }).sort({ createdAt: -1 }).toArray(),
            db.collection('erp_warehouses').find({ tenantId: user.tenantId }).toArray(),
            db.collection('tenant_products').find({ tenantId: user.tenantId }).toArray(),
        ]);

        const warehouseNames = Object.fromEntries(warehouses.map(w => [w._id.toString(), w.name]));
        const itemNames = Object.fromEntries(items.map(i => [i.itemId, { name: i.name, sku: i.sku || '', unit: i.unit || 'Nos', ...(i.unitsPerPack > 1 ? { unitsPerPack: i.unitsPerPack, packUnit: i.packUnit || 'Box' } : {}) }]));

        // A stock move's "reference" is free text (often the invoice/PO number the move
        // relates to) - resolve it against actual documents where it matches exactly, so
        // the Recent Moves list can link straight through to that invoice's PDF instead of
        // making the user go search for it manually.
        const references = [...new Set(moves.slice(0, 20).map(m => m.reference).filter(Boolean))];
        const linkedDocs = references.length
            ? await db.collection('tenant_documents').find({ tenantId: user.tenantId, docNumber: { $in: references } }).project({ docNumber: 1 }).toArray()
            : [];
        const docIdByNumber = Object.fromEntries(linkedDocs.map(d => [d.docNumber, d._id.toString()]));

        const levels = new Map(); // `${itemId}::${warehouseId}` -> qty
        for (const m of moves) {
            const key = `${m.itemId}::${m.warehouseId}`;
            const signedQty = m.type === 'out' ? -Math.abs(m.qty) : m.qty;
            levels.set(key, (levels.get(key) || 0) + signedQty);
        }

        const stockLevels = Array.from(levels.entries()).map(([key, qty]) => {
            const [itemId, warehouseId] = key.split('::');
            const item = itemNames[itemId] || { name: 'Unknown item', sku: '', unit: 'Nos' };
            return {
                itemId, warehouseId, qty,
                itemName: item.name, sku: item.sku, unit: item.unit, unitsPerPack: item.unitsPerPack, packUnit: item.packUnit,
                warehouseName: warehouseNames[warehouseId] || 'Unknown warehouse',
            };
        }).filter(l => l.qty !== 0).sort((a, b) => a.itemName.localeCompare(b.itemName));

        // Per-batch view, only when the tenant tracks batches. Sorted earliest
        // expiry first, so the stock to move next is at the top.
        const settings = await loadInventorySettings(db, user.tenantId);
        let batchLevels = [];
        const expirySummary = { expired: 0, expiring: 0, alertDays: settings.expiryAlertDays };
        if (settings.batchTracking) {
            const now = new Date();
            batchLevels = (await loadBatchBalances(db, user.tenantId))
                .filter(b => b.qty !== 0)
                .sort((a, b) => fefoOrder(a, b) || (itemNames[a.itemId]?.name || '').localeCompare(itemNames[b.itemId]?.name || ''))
                .map(b => {
                    const item = itemNames[b.itemId] || { name: 'Unknown item', sku: '', unit: 'Nos' };
                    const status = settings.expiryTracking ? expiryStatus(b.expiryDate, settings.expiryAlertDays, now) : null;
                    if (b.qty > 0 && status === 'expired') expirySummary.expired++;
                    if (b.qty > 0 && status === 'expiring') expirySummary.expiring++;
                    return {
                        ...b,
                        itemName: item.name, sku: item.sku, unit: item.unit, unitsPerPack: item.unitsPerPack, packUnit: item.packUnit,
                        warehouseName: warehouseNames[b.warehouseId] || 'Unknown warehouse',
                        status,
                        daysLeft: settings.expiryTracking ? daysToExpiry(b.expiryDate, now) : null,
                    };
                });
        }

        return NextResponse.json({
            settings,
            stockLevels,
            batchLevels,
            expirySummary,
            recentMoves: moves.slice(0, 20).map(m => ({
                ...m, _id: m._id.toString(),
                itemName: itemNames[m.itemId]?.name || 'Unknown item',
                warehouseName: warehouseNames[m.warehouseId] || 'Unknown warehouse',
                linkedDocId: m.reference ? (docIdByNumber[m.reference] || null) : null,
            })),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/inventory/stock') }, { status: 500 });
    }
}

/**
 * POST /api/cloud/erp/inventory/stock
 * Records a stock move (in / out / adjustment). Adjustment qty may be negative.
 * With batch tracking on, the move names a batch (and an expiry, coming in);
 * an out move with no batch is split across batches, earliest expiry first.
 */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'inventory');
        if (denied) return denied;

        const body = await req.json();
        const itemId = sanitizeStr(body.itemId, 100);
        const warehouseId = sanitizeStr(body.warehouseId, 100);
        const type = MOVE_TYPES.includes(body.type) ? body.type : null;
        const qty = sanitizeNum(body.qty);

        if (!itemId) return NextResponse.json({ error: 'Item is required.' }, { status: 400 });
        if (!warehouseId) return NextResponse.json({ error: 'Warehouse is required.' }, { status: 400 });
        if (!type) return NextResponse.json({ error: 'Move type must be one of: in, out, adjustment.' }, { status: 400 });
        if (!qty) return NextResponse.json({ error: 'Quantity must be a non-zero number.' }, { status: 400 });
        if (type !== 'adjustment' && qty < 0) return NextResponse.json({ error: 'Quantity must be positive for in/out moves.' }, { status: 400 });

        const db = await getCloudDb();

        const [item, warehouse] = await Promise.all([
            db.collection('tenant_products').findOne({ tenantId: user.tenantId, itemId }),
            ObjectId.isValid(warehouseId)
                ? db.collection('erp_warehouses').findOne({ tenantId: user.tenantId, _id: new ObjectId(warehouseId) })
                : null,
        ]);
        if (!item) return NextResponse.json({ error: 'Item not found.' }, { status: 404 });
        if (!warehouse) return NextResponse.json({ error: 'Warehouse not found.' }, { status: 404 });

        const reference = sanitizeStr(body.reference, 200);
        const notes = sanitizeStr(body.notes, 1000);
        const base = { tenantId: user.tenantId, itemId, warehouseId, type, reference, notes, by: user.email };

        // Batch rules (lib/cloud/inventory/batches.js). With tracking off this
        // returns no batch and the move is written exactly as before.
        const settings = await loadInventorySettings(db, user.tenantId);
        const balances = settings.batchTracking ? await loadBatchBalances(db, user.tenantId, [itemId]) : [];
        const check = checkBatchMove({
            settings, type, qty, itemId, warehouseId,
            batchNo: body.batchNo, expiry: body.expiry, balances,
        });
        if (check.error) return NextResponse.json({ error: check.error }, { status: 400 });

        // An issue with no batch chosen: split it across batches, earliest
        // expiry first. One move per batch, so each batch's count stays true.
        let planned;
        if (check.auto) {
            const here = balances.filter(b => b.itemId === itemId && b.warehouseId === warehouseId);
            const plan = allocateFefo(here, qty, { allowExpired: !settings.blockExpiredIssue });
            if (plan.shortfall > 0) {
                const expiredNote = plan.expiredQty > 0 ? ` (${plan.expiredQty} more is expired and cannot be issued)` : '';
                return NextResponse.json({ error: `Only ${Math.abs(qty) - plan.shortfall} of ${item.name} available in ${warehouse.name}${expiredNote}.` }, { status: 400 });
            }
            planned = plan.allocations.map(a => ({ ...base, qty: a.qty, batchNo: a.batchNo, expiryDate: a.expiryDate }));
        } else {
            planned = [{ ...base, qty, batchNo: check.batchNo, expiryDate: check.expiryDate }];
        }

        const docs = [];
        for (const p of planned) {
            const doc = { ...p, moveNumber: await generateErpNumber(user.tenantId, 'stockMove'), createdAt: new Date() };
            if (!settings.batchTracking) { delete doc.batchNo; delete doc.expiryDate; }
            applyToBalances(balances, doc);
            docs.push(doc);
        }

        const result = await db.collection('erp_stock_moves').insertMany(docs);
        return NextResponse.json({
            success: true,
            _id: result.insertedIds[0].toString(),
            moveNumber: docs.map(d => d.moveNumber).join(', '),
            moves: docs.map(d => ({ moveNumber: d.moveNumber, batchNo: d.batchNo ?? null, qty: d.qty })),
        }, { status: 201 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/inventory/stock') }, { status: 500 });
    }
}
