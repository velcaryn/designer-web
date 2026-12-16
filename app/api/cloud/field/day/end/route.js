import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, istTime, sanitizeFix, locationWarnings } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { eventTime, minutesBetween } from '@/lib/cloud/field/metrics';
import { formatMinutes, formatDistance, formatRupees } from '@/lib/cloud/field/constants';
import { DAYS, VISITS, loadDay, refreshDayTotals, markAttendance } from '@/lib/cloud/field/server';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/day/end { fix, deviceAt }
 * Ends today. A visit still checked in is checked out at the same moment and
 * flagged 'auto', so the board never shows a rep "at" a place overnight.
 */
export async function POST(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const body = await req.json().catch(() => ({}));
        const date = istDayKey();
        const tenantId = user.tenantId;
        const { day, visits } = await loadDay(db, tenantId, employeeId, date);
        if (!day?.start?.at) return NextResponse.json({ error: 'Your day has not started.' }, { status: 409 });
        if (day.end?.at) return NextResponse.json({ success: true, already: true });

        const now = new Date();
        const latest = [day.start.at, ...visits.map(v => v.checkIn?.at), ...visits.map(v => v.checkOut?.at)].filter(Boolean).map(d => new Date(d)).sort((a, b) => b - a)[0];
        const { at, source } = eventTime(body.deviceAt, now, latest);
        const fix = sanitizeFix(body.fix);

        const open = visits.find(v => v.status === 'in_progress');
        if (open) {
            await db.collection(VISITS).updateOne({ _id: open._id, status: 'in_progress' }, {
                $set: {
                    status: 'completed',
                    checkOut: { at, deviceAt: body.deviceAt || null, timeSource: source, fix, auto: true },
                    onSiteMin: minutesBetween(open.checkIn?.at, at),
                    updatedAt: now,
                },
            });
        }

        // Ended from a computer: noted for the office, never shown on the phone.
        const warnings = locationWarnings({ kind: 'day_end', at, fix, device: describeDevice(req.headers) }).map(w => ({ ...w, event: 'day_end', at }));
        await db.collection(DAYS).updateOne({ _id: day._id }, {
            $set: { end: { at, deviceAt: body.deviceAt || null, timeSource: source, fix }, status: 'closed', updatedAt: now },
            ...(warnings.length ? { $push: { warnings: { $each: warnings } } } : {}),
        });
        await markAttendance(db, { tenantId, employee, date, checkOut: at });
        const s = await refreshDayTotals(db, tenantId, employeeId, date);

        const parts = [
            `${s.done} of ${s.planned + s.unplanned} visit${s.planned + s.unplanned === 1 ? '' : 's'} done`,
            `on site ${formatMinutes(s.onSiteMin)}`,
            `travel ${formatMinutes(s.travelMin)}, ${formatDistance(s.km)}`,
        ];
        if (s.ordersCount) parts.push(`${formatRupees(s.ordersValue)} in quotes and invoices`);
        if (s.skipped) parts.push(`${s.skipped} skipped`);
        await notify(db, {
            tenantId, audience: 'admins', kind: 'day_ended',
            title: `🌇 ${employee.name} ended the day at ${istTime(at)}`,
            body: `${parts.join(' · ')}.${open ? ` ${open.place?.name || 'A visit'} was still open and was closed automatically.` : ''}`,
            link: '/cloud/dashboard/field', refs: { employeeId, date }, actor: { employeeId, name: employee.name },
        }, { background: true });
        return NextResponse.json({ success: true, summary: s, autoClosed: open ? String(open._id) : null });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/day/end') }, { status: 500 });
    }
}
