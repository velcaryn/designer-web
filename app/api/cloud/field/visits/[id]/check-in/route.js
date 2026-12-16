import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey, istTime, sanitizeFix, GEOFENCE_M } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { eventTime, travelLeg, previousEvent } from '@/lib/cloud/field/metrics';
import { sanitizeReason } from '@/lib/cloud/field/constants';
import { DAYS, VISITS, loadDay, startDay, refreshDayTotals, publicVisit } from '@/lib/cloud/field/server';
import { placePin, judgeFix, pinPlace, checkInAlert } from '@/lib/cloud/field/checkIn';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/visits/[id]/check-in
 *   { deviceAt, fixLater: true }                          the phone's tap
 *   { deviceAt, fix | noFixReason, offsiteReason? }       one step, as older phones send it
 *
 * Records arrival: the time and the leg travelled since the previous event
 * (the last check-out, or Start day). Only one visit may be checked in at a
 * time, a check-in on a day never started starts it here, and a check-in
 * after End day opens the day again (see below).
 *
 * With fixLater the location is not waited for: the visit opens at once and
 * the phone sends the GPS reading to check-in/location when it has one,
 * where the distance from the pin, the leg's kilometres and a first pin are
 * worked out (lib/cloud/field/checkIn.js). Without it, the fix comes with the
 * tap and a far-away check-in needs its reason first:
 * 409 { code: 'reason_required', distanceM } asks the phone for one.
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

        const today = istDayKey();
        if (visit.date !== today) return NextResponse.json({ error: `This visit is planned for ${visit.date}, not today.` }, { status: 409 });
        if (visit.status === 'in_progress') return NextResponse.json({ success: true, already: true, visit: publicVisit(visit) });
        if (visit.status !== 'planned') return NextResponse.json({ error: visit.status === 'completed' ? 'This visit is already done.' : 'This visit was skipped.' }, { status: 409 });

        const open = await db.collection(VISITS).findOne({ tenantId, employeeId, status: 'in_progress' });
        if (open) return NextResponse.json({ error: `Check out of ${open.place?.name || 'your current visit'} first.`, code: 'other_open', openVisitId: String(open._id) }, { status: 409 });

        const body = await req.json().catch(() => ({}));
        const fixLater = body.fixLater === true;
        const fix = fixLater ? null : sanitizeFix(body.fix);
        const offsiteReason = sanitizeReason(body.offsiteReason);
        const noFixReason = fixLater ? '' : sanitizeReason(body.noFixReason);
        if (!fixLater && !fix && !noFixReason) return NextResponse.json({ error: 'Location is needed to check in.', code: 'fix_required' }, { status: 400 });

        const [{ client, pin }, loaded] = await Promise.all([placePin(db, tenantId, visit), loadDay(db, tenantId, employeeId, today)]);
        let { day } = loaded;
        const now = new Date();
        const prev = previousEvent(day, loaded.visits, visit._id);
        const { at, source } = eventTime(body.deviceAt, now, prev?.at || null);
        const device = describeDevice(req.headers);

        let judged = { distanceM: null, offsite: false, leg: travelLeg(prev, at, null), warnings: [], canPin: false };
        if (!fixLater) {
            judged = judgeFix({ fix, pin, day, visits: loaded.visits, visit, at, device });
            if (judged.offsite && !offsiteReason) {
                const d = judged.distanceM;
                return NextResponse.json({ error: `You are about ${d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${d} m`} from ${visit.place?.name || 'this place'}.`, code: 'reason_required', distanceM: d, geofenceM: GEOFENCE_M }, { status: 409 });
            }
        }
        if (!day?.start?.at) {
            ({ day } = await startDay(db, { tenantId, employee, date: today, at, timeSource: source, deviceAt: body.deviceAt || null, fix, autoStarted: true }));
        }

        const checkIn = {
            at, deviceAt: body.deviceAt || null, timeSource: source, fix,
            fixPending: fixLater,
            distanceM: judged.distanceM, offsite: judged.offsite, offsiteReason: judged.offsite ? offsiteReason : '',
            noFix: !fixLater && !fix, noFixReason: !fixLater && !fix ? noFixReason : '',
            // No previous event means this check-in itself started the day:
            // there is no leg to measure.
            travel: judged.leg,
            device: device.label,
        };
        const set = { status: 'in_progress', checkIn, updatedAt: now };

        let pinned = false;
        if (judged.canPin && await pinPlace(db, client, fix, employee, employeeId, now)) {
            set['place.pin'] = { lat: fix.lat, lng: fix.lng };
            pinned = true;
        }

        // The location warnings are kept on the visit for the office, outside
        // checkIn, so the phone is never sent them.
        const r = await db.collection(VISITS).updateOne({ _id: visit._id, status: 'planned' }, { $set: set, ...(judged.warnings.length ? { $push: { warnings: { $each: judged.warnings } } } : {}) });
        if (!r.modifiedCount) return NextResponse.json({ error: 'This visit changed. Pull to refresh.' }, { status: 409 });

        // A check-in after End day: the rep went on to one more place. Left
        // ended, the day would read "Day ended" on the board while the rep is
        // checked in, and nothing on the phone could close it. So the day opens
        // again: End day closes it once more, attendance takes the later time,
        // and the earlier end stays on the day as `reopened`.
        let reopened = false;
        if (day?.end?.at) {
            const rd = await db.collection(DAYS).updateOne(
                { _id: day._id, 'end.at': day.end.at },
                { $set: { status: 'active', updatedAt: now }, $unset: { end: '' }, $push: { reopened: { at, endedAt: day.end.at, visitId: String(visit._id) } } },
            );
            reopened = rd.modifiedCount === 1;
        }
        const summary = await refreshDayTotals(db, tenantId, employeeId, today);
        const fresh = { ...visit, ...set, place: pinned ? { ...visit.place, pin: set['place.pin'] } : visit.place };
        delete fresh['place.pin'];

        const alert = checkInAlert({ employee, visit, at, leg: judged.leg, summary, timeText: istTime(at) });
        // Stored now; Telegram after the response, so the rep never waits on it.
        await notify(db, {
            tenantId, audience: 'admins', kind: 'visit_checked_in', title: alert.title, body: alert.body,
            link: `/cloud/dashboard/field?visit=${visit._id}`,
            refs: { visitId: String(visit._id), employeeId, date: today },
            actor: { employeeId, name: employee.name },
        }, { background: true });

        return NextResponse.json({ success: true, visit: publicVisit(fresh), pinned, reopened, summary, fixLater });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/check-in') }, { status: 500 });
    }
}
