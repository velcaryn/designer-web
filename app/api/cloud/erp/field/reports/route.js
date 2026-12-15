import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey, addDays } from '@/lib/cloud/field/geo';
import { fieldReport } from '@/lib/cloud/field/metrics';
import { DAYS, VISITS, publicVisit } from '@/lib/cloud/field/server';
import { fieldReps } from '@/lib/cloud/field/admin';

export const dynamic = 'force-dynamic';

const MAX_RANGE_DAYS = 93;

/** GET /api/cloud/erp/field/reports?from=&to=[&employeeId=] - the analysis over a range. */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const sp = new URL(req.url).searchParams;
        const today = istDayKey();
        const to = isDayKey(sp.get('to')) ? sp.get('to') : today;
        let from = isDayKey(sp.get('from')) ? sp.get('from') : addDays(to, -6);
        if (from > to) return NextResponse.json({ error: 'The start date is after the end date.' }, { status: 400 });
        if (addDays(from, MAX_RANGE_DAYS - 1) < to) from = addDays(to, -(MAX_RANGE_DAYS - 1));

        const db = await getCloudDb();
        const tenantId = user.tenantId;
        const reps = await fieldReps(db, tenantId);
        const employeeId = sp.get('employeeId');
        const filter = { tenantId, date: { $gte: from, $lte: to } };
        if (employeeId) {
            if (!reps.some(r => r.employeeId === employeeId)) return NextResponse.json({ error: 'Choose a field rep.' }, { status: 400 });
            filter.employeeId = employeeId;
        }
        const [visits, days] = await Promise.all([
            db.collection(VISITS).find(filter).sort({ date: -1, seq: 1 }).limit(3000).toArray(),
            db.collection(DAYS).find(filter).toArray(),
        ]);
        const report = fieldReport({ visits, days, employees: reps.map(r => ({ _id: r.employeeId, name: r.name })) });
        return NextResponse.json({ from, to, reps, ...report, visits: visits.slice(0, 1000).map(publicVisit) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/reports') }, { status: 500 });
    }
}
