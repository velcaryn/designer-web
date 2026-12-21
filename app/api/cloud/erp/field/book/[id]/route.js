import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { placeRecord } from '@/lib/cloud/field/placeBook';
import { istDayKey } from '@/lib/cloud/field/geo';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/field/book/[id] - one hospital or clinic in full:
 * the customer record, everyone met there, every visit with its notes,
 * card photos and office notes, and its quotes and invoices.
 */
export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const { id } = await context.params;
        const db = await getCloudDb();
        const record = await placeRecord(db, user.tenantId, id, { today: istDayKey() });
        if (!record) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        return NextResponse.json(record);
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/book/[id]') }, { status: 500 });
    }
}
