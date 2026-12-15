import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, monthKeys, dayKeysBetween } from '@/lib/cloud/field/geo';
import { attendanceDayBounds } from '@/lib/cloud/hr/attendanceDay';
import { DAYS, VISITS } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/field/attendance?month=YYYY-MM - the rep's own month, read
 * only: what HR recorded for each day (the admin's word), with the field
 * day's start, end and visits beside it.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const asked = new URL(req.url).searchParams.get('month');
        const range = monthKeys(asked) || monthKeys(istDayKey().slice(0, 7));
        const keys = dayKeysBetween(range.from, range.to);
        // Attendance dates are stored as attendanceDayBounds(day).start, so the
        // lookup goes the same way rather than reading a date back out.
        const startOf = new Map(keys.map(k => [attendanceDayBounds(k).start.getTime(), k]));
        const [records, days, visits] = await Promise.all([
            db.collection('erp_attendance').find({
                tenantId: user.tenantId, employeeId,
                date: { $gte: attendanceDayBounds(range.from).start, $lt: attendanceDayBounds(range.to).end },
            }).toArray(),
            db.collection(DAYS).find({ tenantId: user.tenantId, employeeId, date: { $gte: range.from, $lte: range.to } }).toArray(),
            db.collection(VISITS).find({ tenantId: user.tenantId, employeeId, date: { $gte: range.from, $lte: range.to }, status: 'completed' }, { projection: { date: 1 } }).toArray(),
        ]);
        const byDay = new Map();
        for (const r of records) {
            const k = startOf.get(new Date(r.date).getTime());
            if (k) byDay.set(k, r);
        }
        const done = new Map();
        for (const v of visits) done.set(v.date, (done.get(v.date) || 0) + 1);
        const fieldDays = new Map(days.map(d => [d.date, d]));
        const today = istDayKey();
        const rows = keys.map(k => {
            const a = byDay.get(k);
            const d = fieldDays.get(k);
            return {
                date: k,
                status: a?.status || null,
                checkIn: a?.checkIn || '',
                checkOut: a?.checkOut || '',
                source: a?.source || null,
                started: !!d?.start?.at,
                visitsDone: done.get(k) || 0,
                future: k > today,
            };
        });
        const count = (s) => rows.filter(r => r.status === s).length;
        return NextResponse.json({
            month: range.from.slice(0, 7),
            days: rows,
            totals: { present: count('present'), halfDay: count('half-day'), leave: count('leave'), absent: count('absent'), visits: [...done.values()].reduce((a, b) => a + b, 0) },
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/attendance') }, { status: 500 });
    }
}
