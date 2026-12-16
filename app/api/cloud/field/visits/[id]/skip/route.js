import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey } from '@/lib/cloud/field/geo';
import { sanitizeReason } from '@/lib/cloud/field/constants';
import { VISITS, refreshDayTotals, publicVisit } from '@/lib/cloud/field/server';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/** POST /api/cloud/field/visits/[id]/skip { reason } - a planned visit that will not happen today. */
export async function POST(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
        if (visit.date !== istDayKey()) return NextResponse.json({ error: 'Only today\'s visits can be skipped.' }, { status: 409 });
        if (visit.status !== 'planned') return NextResponse.json({ error: 'Only a visit not yet started can be skipped.' }, { status: 409 });
        const body = await req.json().catch(() => ({}));
        const reason = sanitizeReason(body.reason);
        if (!reason) return NextResponse.json({ error: 'Say why the visit is skipped.' }, { status: 400 });

        const set = { status: 'skipped', skipReason: reason, skippedAt: new Date(), updatedAt: new Date() };
        const r = await db.collection(VISITS).updateOne({ _id: visit._id, status: 'planned' }, { $set: set });
        if (!r.modifiedCount) return NextResponse.json({ error: 'This visit changed. Pull to refresh.' }, { status: 409 });
        const summary = await refreshDayTotals(db, user.tenantId, employeeId, visit.date);
        if (visit.planned !== false) {
            await notify(db, {
                tenantId: user.tenantId, audience: 'admins', kind: 'visit_skipped',
                title: `⏭ ${employee.name} skipped ${visit.place?.name || 'a visit'}`,
                body: `Reason: ${reason}`,
                link: `/cloud/dashboard/field?visit=${visit._id}`,
                refs: { visitId: String(visit._id), employeeId, date: visit.date },
                actor: { employeeId, name: employee.name },
            }, { background: true });
        }
        return NextResponse.json({ success: true, visit: publicVisit({ ...visit, ...set }), summary });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/skip') }, { status: 500 });
    }
}
