import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey } from '@/lib/cloud/field/geo';
import { openFollowUps } from '@/lib/cloud/field/followups';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/field/followups?employeeId= - every follow-up the reps
 * still owe, as of today (or ?asOf=), most urgent first. See followups.js.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const sp = new URL(req.url).searchParams;
        const today = istDayKey();
        const asOf = isDayKey(sp.get('asOf')) && sp.get('asOf') <= today ? sp.get('asOf') : today;
        const employeeId = /^[a-f\d]{24}$/i.test(sp.get('employeeId') || '') ? sp.get('employeeId') : null;
        const db = await getCloudDb();
        const followUps = await openFollowUps(db, user.tenantId, { asOf, employeeId });
        return NextResponse.json({ asOf, followUps });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/followups') }, { status: 500 });
    }
}
