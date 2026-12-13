import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { sanitizeInventorySettings } from '@/lib/cloud/inventory/batches';
import { loadInventorySettings } from '@/lib/cloud/inventory/stockServer';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/inventory/settings
 * Batch and expiry settings in force for the caller's tenant. Any signed-in
 * user of the tenant may read them: the Purchases and Sales Orders screens
 * need them to know whether to ask for batches, and those users may not have
 * the config module. The answer is four flags, nothing sensitive.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const db = await getCloudDb();
        return NextResponse.json({ settings: await loadInventorySettings(db, user.tenantId) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/inventory/settings') }, { status: 500 });
    }
}

/**
 * PUT /api/cloud/erp/inventory/settings
 * Changing them is a workspace setting, so it needs the config module.
 * Only the four known fields are stored (sanitizeInventorySettings).
 */
export async function PUT(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'config');
        if (denied) return denied;

        const body = await req.json().catch(() => ({}));
        const settings = sanitizeInventorySettings(body?.settings ?? body);

        const db = await getCloudDb();
        const result = await db.collection('tenants').updateOne(
            { tenantId: user.tenantId },
            { $set: { inventorySettings: settings, updatedAt: new Date() } }
        );
        if (result.matchedCount === 0) return NextResponse.json({ error: 'Tenant record not found.' }, { status: 404 });

        return NextResponse.json({ success: true, settings });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/erp/inventory/settings') }, { status: 500 });
    }
}
