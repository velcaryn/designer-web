import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, isDayKey } from '@/lib/cloud/field/geo';
import { daySummary } from '@/lib/cloud/field/metrics';
import { loadDay, publicVisit } from '@/lib/cloud/field/server';
import { notificationScope } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/field/today[?date=YYYY-MM-DD] - the rep's day: the stops his
 * admin planned plus any he added, in order, with the running totals.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const asked = new URL(req.url).searchParams.get('date');
        const today = istDayKey();
        const date = isDayKey(asked) ? asked : today;
        const { day, visits } = await loadDay(db, user.tenantId, employeeId, date);
        const unread = await db.collection('erp_notifications').countDocuments({ ...notificationScope(user), readBy: { $ne: String(user.sub) } });
        return NextResponse.json({
            date,
            today,
            isToday: date === today,
            day: day ? { start: day.start || null, end: day.end || null, status: day.status } : null,
            visits: visits.map(publicVisit),
            summary: daySummary(day, visits),
            unread,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/today') }, { status: 500 });
    }
}
