import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey } from '@/lib/cloud/field/geo';
import { VISITS } from '@/lib/cloud/field/server';
import { visitDetails } from '@/lib/cloud/field/officeDetails';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/field/board/details?date= - the rest of every visit on
 * the board, in one answer (lib/cloud/field/officeDetails.js): map links,
 * address and phone, card photos, quotes and invoices, and each place's
 * earlier visits.
 *
 * The board draws its list first and asks for this straight after, so a
 * stop's details are already there when the office opens it.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const db = await getCloudDb();
        const asked = new URL(req.url).searchParams.get('date');
        const date = isDayKey(asked) ? asked : istDayKey();
        const tenantId = user.tenantId;
        const visits = await db.collection(VISITS).find(
            { tenantId, date },
            { projection: { date: 1, checkIn: 1, checkOut: 1, place: 1, photos: 1, documents: 1, clientId: 1 } },
        ).toArray();
        const details = await visitDetails(db, tenantId, visits);
        return NextResponse.json({ date, details });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/board/details') }, { status: 500 });
    }
}
