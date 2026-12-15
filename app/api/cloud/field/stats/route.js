import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, monthKeys } from '@/lib/cloud/field/geo';
import { fieldReport, fullDayStreak } from '@/lib/cloud/field/metrics';
import { DAYS, VISITS } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/field/stats?month=YYYY-MM - the rep's own month in numbers, for the Me tab. */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const asked = new URL(req.url).searchParams.get('month');
        const range = monthKeys(asked) || monthKeys(istDayKey().slice(0, 7));
        const filter = { tenantId: user.tenantId, employeeId, date: { $gte: range.from, $lte: range.to } };
        const [visits, days] = await Promise.all([
            db.collection(VISITS).find(filter).toArray(),
            db.collection(DAYS).find(filter).toArray(),
        ]);
        const { reps } = fieldReport({ visits, days, employees: [employee] });
        const me = reps[0] || null;
        const perDay = me?.perDay || [];
        const best = perDay.reduce((b, d) => (d.done > (b?.done || 0) ? d : b), null);
        return NextResponse.json({
            month: range.from.slice(0, 7),
            stats: me ? {
                daysWorked: me.daysWorked, visitsDone: me.done, planned: me.planned, completionPct: me.completionPct,
                avgOnSiteMin: me.avgOnSiteMin, km: me.km, travelMin: me.travelMin, ordersCount: me.ordersCount, ordersValue: me.ordersValue,
                visitsPerDay: me.visitsPerDay, bestDay: best ? { date: best.date, done: best.done } : null,
                streak: fullDayStreak(perDay, istDayKey()),
            } : null,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/stats') }, { status: 500 });
    }
}
