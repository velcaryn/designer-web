import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, istTime, sanitizeFix, locationWarnings } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { eventTime } from '@/lib/cloud/field/metrics';
import { DAYS, loadDay, startDay } from '@/lib/cloud/field/server';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/day/start { fix, deviceAt }
 * Starts today: the first fix of the day (travel to the first visit is
 * measured from it) and attendance marked present.
 */
export async function POST(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const body = await req.json().catch(() => ({}));
        const date = istDayKey();
        const now = new Date();
        const { at, source } = eventTime(body.deviceAt, now);
        if (istDayKey(at) !== date) return NextResponse.json({ error: 'That tap was from another day. Tap Start my day again.' }, { status: 409 });
        const fix = sanitizeFix(body.fix);

        const { day, created } = await startDay(db, { tenantId: user.tenantId, employee, date, at, timeSource: source, deviceAt: body.deviceAt || null, fix });
        if (created) {
            // Started from a computer: noted for the office, never shown on the phone.
            const warnings = locationWarnings({ kind: 'day_start', at, fix, device: describeDevice(req.headers) }).map(w => ({ ...w, event: 'day_start', at }));
            if (warnings.length) await db.collection(DAYS).updateOne({ _id: day._id }, { $push: { warnings: { $each: warnings } } });
            const { visits } = await loadDay(db, user.tenantId, employeeId, date);
            const planned = visits.filter(v => v.planned !== false).length;
            await notify(db, {
                tenantId: user.tenantId, audience: 'admins', kind: 'day_started',
                title: `🌅 ${employee.name} started the day at ${istTime(at)}`,
                body: planned ? `${planned} visit${planned === 1 ? '' : 's'} planned today.` : 'No visits planned for today yet.',
                link: '/cloud/dashboard/field', refs: { employeeId, date }, actor: { employeeId, name: employee.name },
            }, { background: true });
        }
        return NextResponse.json({ success: true, created, day: { start: day.start, end: day.end || null, status: day.status } });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/day/start') }, { status: 500 });
    }
}
