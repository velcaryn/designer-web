import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { loadInventorySettings, planFulfilment } from '@/lib/cloud/inventory/stockServer';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/sales/orders/[id]/allocation?warehouseId=...
 * The batches fulfilling this order from that warehouse would issue, earliest
 * expiry first, and any shortfall. Read only: the fulfil step recomputes the
 * same plan when it runs, so a preview that went stale cannot be replayed.
 * Same module gate as the order itself.
 */
export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'crm');
        if (denied) return denied;

        const { id } = await context.params;
        const warehouseId = new URL(req.url).searchParams.get('warehouseId') || '';
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Sales Order not found.' }, { status: 404 });
        if (!ObjectId.isValid(warehouseId)) return NextResponse.json({ error: 'Choose a warehouse.' }, { status: 400 });

        const db = await getCloudDb();
        const [order, warehouse] = await Promise.all([
            db.collection('erp_sales_orders').findOne({ _id: new ObjectId(id), tenantId: user.tenantId }, { projection: { lineItems: 1 } }),
            db.collection('erp_warehouses').findOne({ _id: new ObjectId(warehouseId), tenantId: user.tenantId }, { projection: { _id: 1 } }),
        ]);
        if (!order) return NextResponse.json({ error: 'Sales Order not found.' }, { status: 404 });
        if (!warehouse) return NextResponse.json({ error: 'Warehouse not found.' }, { status: 404 });

        const settings = await loadInventorySettings(db, user.tenantId);
        if (!settings.batchTracking) return NextResponse.json({ settings, lines: [], shortfall: false });

        const plan = await planFulfilment(db, user.tenantId, order.lineItems, warehouseId, settings);
        return NextResponse.json({ settings, ...plan });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/sales/orders/[id]/allocation') }, { status: 500 });
    }
}
