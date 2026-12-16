import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey, sanitizeFix, GEOFENCE_M } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { sanitizeReason } from '@/lib/cloud/field/constants';
import { VISITS, loadDay, refreshDayTotals, publicVisit } from '@/lib/cloud/field/server';
import { placePin, judgeFix, pinPlace } from '@/lib/cloud/field/checkIn';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/visits/[id]/check-in/location
 *   { fix }            the GPS reading taken just after the check-in tap
 *   { noFixReason }    the GPS found nothing: why
 *   { offsiteReason }  the reading was far from the place: why
 *
 * The second step of a check-in (see check-in/route.js and
 * lib/cloud/field/checkIn.js). The visit is already open; this adds where
 * the rep was. A reading far from the pin is recorded and flagged at once,
 * and the answer says so (needsReason), so the phone can ask why without
 * holding the rep up. A fix is taken once: a later one cannot replace the
 * reading the check-in was judged on.
 *
 * Open while the visit is in progress, and after check-out on the same day,
 * because a slow GPS can answer after a quick visit has already ended.
 */
export async function POST(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const tenantId = user.tenantId;
        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
        const ci = visit.checkIn;
        const open = visit.status === 'in_progress' || (visit.status === 'completed' && visit.date === istDayKey());
        if (!ci?.at || !open) return NextResponse.json({ error: 'This visit is not checked in.' }, { status: 409 });

        const body = await req.json().catch(() => ({}));
        const fix = sanitizeFix(body.fix);
        const offsiteReason = sanitizeReason(body.offsiteReason);
        const noFixReason = sanitizeReason(body.noFixReason);
        const now = new Date();
        let pinned = false;

        if (fix && ci.fixPending) {
            const [{ client, pin }, loaded] = await Promise.all([placePin(db, tenantId, visit), loadDay(db, tenantId, employeeId, visit.date)]);
            const device = describeDevice(req.headers);
            const judged = judgeFix({ fix, pin, day: loaded.day, visits: loaded.visits, visit, at: ci.at, device });
            const set = {
                'checkIn.fix': fix,
                'checkIn.fixPending': false,
                'checkIn.fixAt': now,
                'checkIn.distanceM': judged.distanceM,
                'checkIn.offsite': judged.offsite,
                'checkIn.offsiteReason': judged.offsite ? offsiteReason : '',
                'checkIn.noFix': false,
                'checkIn.noFixReason': '',
                'checkIn.travel': judged.leg,
                updatedAt: now,
            };
            if (judged.canPin && await pinPlace(db, client, fix, employee, employeeId, now)) {
                set['place.pin'] = { lat: fix.lat, lng: fix.lng };
                pinned = true;
            }
            const r = await db.collection(VISITS).updateOne(
                { _id: visit._id, 'checkIn.fixPending': true },
                { $set: set, ...(judged.warnings.length ? { $push: { warnings: { $each: judged.warnings } } } : {}) },
            );
            if (!r.modifiedCount) return NextResponse.json({ error: 'The location of this check-in is already in.' }, { status: 409 });
            await refreshDayTotals(db, tenantId, employeeId, visit.date);
        } else if (fix) {
            return NextResponse.json({ error: 'The location of this check-in is already in.' }, { status: 409 });
        } else if (noFixReason && ci.fixPending) {
            await db.collection(VISITS).updateOne(
                { _id: visit._id, 'checkIn.fixPending': true },
                { $set: { 'checkIn.fixPending': false, 'checkIn.noFix': true, 'checkIn.noFixReason': noFixReason, updatedAt: now } },
            );
        } else if (offsiteReason && ci.offsite) {
            await db.collection(VISITS).updateOne({ _id: visit._id, 'checkIn.offsite': true }, { $set: { 'checkIn.offsiteReason': offsiteReason, updatedAt: now } });
        } else if (!fix && !noFixReason && !offsiteReason) {
            return NextResponse.json({ error: 'Send the location, or why there is none.' }, { status: 400 });
        }

        const fresh = await db.collection(VISITS).findOne({ _id: visit._id });
        const c = fresh.checkIn || {};
        return NextResponse.json({
            success: true,
            visit: publicVisit(fresh),
            pinned,
            distanceM: Number.isFinite(c.distanceM) ? c.distanceM : null,
            geofenceM: GEOFENCE_M,
            needsReason: !!c.offsite && !c.offsiteReason,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/check-in/location') }, { status: 500 });
    }
}
