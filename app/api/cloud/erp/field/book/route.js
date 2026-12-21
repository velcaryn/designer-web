import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { placeDirectory } from '@/lib/cloud/field/placeBook';
import { istDayKey } from '@/lib/cloud/field/geo';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/field/book - the hospital and clinic book: every
 * customer the field team calls on, with its pin, visits, first and latest
 * visit and any open follow-up. lib/cloud/field/placeBook.js
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const db = await getCloudDb();
        const places = await placeDirectory(db, user.tenantId, { today: istDayKey() });
        return NextResponse.json({ places, today: istDayKey() });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/book') }, { status: 500 });
    }
}
