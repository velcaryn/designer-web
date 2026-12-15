import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey } from '@/lib/cloud/field/geo';
import { daySummary, previousEvent } from '@/lib/cloud/field/metrics';
import { DAYS, VISITS, officeVisit } from '@/lib/cloud/field/server';
import { fieldReps } from '@/lib/cloud/field/admin';

export const dynamic = 'force-dynamic';

/** Where a rep is in his day, in one line for the board. */
function stateOf(day, visits) {
    if (!day?.start?.at) return { kind: visits.length ? 'not_started' : 'no_plan' };
    // Checked in somewhere is where the rep is, even on a day marked ended
    // (a check-in after End day opens the day again; older days may not have).
    const open = visits.find(v => v.status === 'in_progress');
    if (open) return { kind: 'at', place: open.place?.name || '', since: open.checkIn?.at, visitId: String(open._id), offsite: !!open.checkIn?.offsite };
    if (day.end?.at) return { kind: 'ended', since: day.end.at };
    const prev = previousEvent(day, visits);
    const next = visits.find(v => v.status === 'planned');
    return { kind: next ? 'travelling' : 'idle', place: next?.place?.name || '', since: prev?.at || day.start.at };
}

/** GET /api/cloud/erp/field/board?date= - every rep's day at a glance. */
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
        const [reps, days, visits] = await Promise.all([
            fieldReps(db, tenantId),
            db.collection(DAYS).find({ tenantId, date }).toArray(),
            db.collection(VISITS).find({ tenantId, date }).sort({ seq: 1, createdAt: 1 }).toArray(),
        ]);
        const now = new Date();
        const board = reps.map(rep => {
            const day = days.find(d => d.employeeId === rep.employeeId) || null;
            const vs = visits.filter(v => v.employeeId === rep.employeeId);
            return {
                rep,
                day: day ? { start: day.start || null, end: day.end || null, reopened: Array.isArray(day.reopened) ? day.reopened : [], warnings: Array.isArray(day.warnings) ? day.warnings : [] } : null,
                state: stateOf(day, vs),
                summary: daySummary(day, vs, day?.end?.at ? new Date(day.end.at) : now),
                visits: vs.map(officeVisit),
            };
        });
        return NextResponse.json({ date, today: istDayKey(), board });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/board') }, { status: 500 });
    }
}
