import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { sanitizeFix, locationWarnings, fixesOfVisits, placeKeyOf } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { VISITS, loadDay, publicVisit } from '@/lib/cloud/field/server';
import { placePin } from '@/lib/cloud/field/checkIn';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/visits/[id]/check-out/location { fix }
 *
 * The second step of a check-out sent with fixLater (see check-out/route.js):
 * where the rep was on leaving, judged against the check-in and the place's
 * pin the same way, its warnings kept on the visit for the office. Taken
 * once. The next leg reads this fix when its own check-in location comes in.
 */
export async function POST(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const tenantId = user.tenantId;
        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
        if (visit.status !== 'completed' || !visit.checkOut?.fixPending) return NextResponse.json({ error: 'This check-out is not waiting for a location.' }, { status: 409 });

        const body = await req.json().catch(() => ({}));
        const fix = sanitizeFix(body.fix);
        if (!fix) return NextResponse.json({ error: 'Send the location.' }, { status: 400 });

        const [{ pin }, { visits }] = await Promise.all([placePin(db, tenantId, visit), loadDay(db, tenantId, employeeId, visit.date)]);
        const at = visit.checkOut.at;
        const warnings = locationWarnings({
            kind: 'check_out', at, fix, prev: { at: visit.checkIn?.at, fix: visit.checkIn?.fix || null }, pin,
            others: fixesOfVisits(visits, visit._id), placeKey: placeKeyOf(visit), device: describeDevice(req.headers),
        }).map(w => ({ ...w, event: 'check_out', at }))
            // The check-out itself already noted what needs no fix (a computer).
            .filter(w => !(visit.warnings || []).some(x => x.event === 'check_out' && x.code === w.code));
        const now = new Date();
        const r = await db.collection(VISITS).updateOne(
            { _id: visit._id, 'checkOut.fixPending': true },
            { $set: { 'checkOut.fix': fix, 'checkOut.fixPending': false, 'checkOut.fixAt': now, updatedAt: now }, ...(warnings.length ? { $push: { warnings: { $each: warnings } } } : {}) },
        );
        if (!r.modifiedCount) return NextResponse.json({ error: 'The location of this check-out is already in.' }, { status: 409 });
        const fresh = await db.collection(VISITS).findOne({ _id: visit._id });
        return NextResponse.json({ success: true, visit: publicVisit(fresh) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/check-out/location') }, { status: 500 });
    }
}
