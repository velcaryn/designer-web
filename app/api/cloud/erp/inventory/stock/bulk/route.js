import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { generateErpNumber, sanitizeStr, sanitizeNum } from '@/lib/erpHelpers';
import { permissionDenied } from '@/lib/permissions';
import { checkBatchMove, allocateFefo } from '@/lib/cloud/inventory/batches';
import { loadInventorySettings, loadBatchBalances, applyToBalances } from '@/lib/cloud/inventory/stockServer';

export const dynamic = 'force-dynamic';

const MOVE_TYPES = ['in', 'out', 'adjustment'];

/**
 * POST /api/cloud/erp/inventory/stock/bulk
 * Bulk-records stock moves from a CSV import. Rows are resolved to itemId/warehouseId
 * client-side (against the tenant's own items/warehouses lists) before being sent here -
 * this endpoint re-validates each row belongs to the tenant rather than trusting the client.
 *
 * With batch tracking on, each row is checked by the same rules as a manual
 * move, against the balances on record PLUS the rows before it in the same
 * file, so a file cannot issue the same batch twice. A row that fails is
 * skipped and reported with its reason; the rest are imported.
 */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'inventory');
        if (denied) return denied;

        const body = await req.json();
        const rows = Array.isArray(body.moves) ? body.moves : [];
        if (rows.length === 0) return NextResponse.json({ error: 'No stock moves to import.' }, { status: 400 });

        const db = await getCloudDb();
        const [items, warehouses] = await Promise.all([
            db.collection('tenant_products').find({ tenantId: user.tenantId }).toArray(),
            db.collection('erp_warehouses').find({ tenantId: user.tenantId }).toArray(),
        ]);
        const validItemIds = new Set(items.map(i => i.itemId));
        const validWarehouseIds = new Set(warehouses.map(w => w._id.toString()));

        const settings = await loadInventorySettings(db, user.tenantId);
        const balances = settings.batchTracking ? await loadBatchBalances(db, user.tenantId) : [];

        const docs = [];
        let skipped = 0;
        const rejected = [];

        for (const [index, row] of rows.slice(0, 500).entries()) {
            const itemId = sanitizeStr(row.itemId, 100);
            const warehouseId = sanitizeStr(row.warehouseId, 100);
            const type = MOVE_TYPES.includes(row.type) ? row.type : null;
            const qty = sanitizeNum(row.qty);

            const isValid = itemId && warehouseId && type && qty !== 0
                && validItemIds.has(itemId) && validWarehouseIds.has(warehouseId)
                && (type === 'adjustment' || qty > 0);

            if (!isValid) { skipped++; continue; }

            const base = {
                tenantId: user.tenantId, itemId, warehouseId, type,
                reference: sanitizeStr(row.reference, 200),
                notes: sanitizeStr(row.notes, 1000),
                by: user.email,
            };

            let planned = [{ ...base, qty }];
            if (settings.batchTracking) {
                const check = checkBatchMove({
                    settings, type, qty, itemId, warehouseId,
                    batchNo: row.batchNo, expiry: row.expiry, balances,
                });
                if (check.error) { skipped++; rejected.push({ row: index + 1, error: check.error }); continue; }
                if (check.auto) {
                    const plan = allocateFefo(
                        balances.filter(b => b.itemId === itemId && b.warehouseId === warehouseId),
                        qty, { allowExpired: !settings.blockExpiredIssue }
                    );
                    if (plan.shortfall > 0) {
                        skipped++;
                        rejected.push({ row: index + 1, error: `Only ${Math.abs(qty) - plan.shortfall} available to issue.` });
                        continue;
                    }
                    planned = plan.allocations.map(a => ({ ...base, qty: a.qty, batchNo: a.batchNo, expiryDate: a.expiryDate }));
                } else {
                    planned = [{ ...base, qty, batchNo: check.batchNo, expiryDate: check.expiryDate }];
                }
            }

            for (const p of planned) {
                const doc = { ...p, moveNumber: await generateErpNumber(user.tenantId, 'stockMove'), createdAt: new Date() };
                if (settings.batchTracking) applyToBalances(balances, doc);
                docs.push(doc);
            }
        }

        if (docs.length === 0) {
            return NextResponse.json({
                error: rejected.length ? `No rows could be imported. Row ${rejected[0].row}: ${rejected[0].error}` : 'No valid stock moves found in the import.',
                rejected,
            }, { status: 400 });
        }

        await db.collection('erp_stock_moves').insertMany(docs);
        return NextResponse.json({ success: true, count: docs.length, skipped, rejected });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/inventory/stock/bulk') }, { status: 500 });
    }
}
