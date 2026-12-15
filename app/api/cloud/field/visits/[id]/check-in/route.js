import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey, sanitizeFix, offsiteCheck, canPinFrom, GEOFENCE_M, locationWarnings, fixesOfVisits, placeKeyOf } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { eventTime, travelLeg, previousEvent } from '@/lib/cloud/field/metrics';
import { sanitizeReason } from '@/lib/cloud/field/constants';
import { DAYS, VISITS, loadDay, startDay, refreshDayTotals, publicVisit } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/visits/[id]/check-in { fix, deviceAt, offsiteReason?, noFixReason? }
 *
 * Records arrival: the time, the GPS fix, how far it is from the place's pin,
 * and the leg travelled since the previous event (the last check-out, or
 * Start day). Far from the pin is allowed, with a reason, and flagged: indoor
 * GPS is often hundreds of metres out. A place with no pin is pinned from a
 * good enough fix. Only one visit may be checked in at a time, a check-in
 * on a day never started starts it here, and a check-in after End day opens
 * the day again (see below).
 *
 * 409 { code: 'reason_required', distanceM } asks the phone for a reason.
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
        const fix = sanitizeFix(body.fix);
        const offsiteReason = sanitizeReason(body.offsiteReason);
        const noFixReason = sanitizeReason(body.noFixReason);
        if (!fix && !noFixReason) return NextResponse.json({ error: 'Location is needed to check in.', code: 'fix_required' }, { status: 400 });

        // The place's pin, read fresh: an earlier visit today may have set it.
        const client = visit.clientId && ObjectId.isValid(visit.clientId)
            ? await db.collection('tenant_clients').findOne({ _id: new ObjectId(visit.clientId), tenantId }, { projection: { geo: 1 } })
            : null;
        const pin = client?.geo && Number.isFinite(client.geo.lat) ? client.geo : null;
        const { distanceM, offsite } = fix ? offsiteCheck(fix, pin) : { distanceM: null, offsite: false };
        if (offsite && !offsiteReason) {
            return NextResponse.json({ error: `You are about ${distanceM >= 1000 ? `${(distanceM / 1000).toFixed(1)} km` : `${distanceM} m`} from ${visit.place?.name || 'this place'}.`, code: 'reason_required', distanceM, geofenceM: GEOFENCE_M }, { status: 409 });
        }

        const loaded = await loadDay(db, tenantId, employeeId, today);
        let { day } = loaded;
        const now = new Date();
        const prev = previousEvent(day, loaded.visits, visit._id);
        const { at, source } = eventTime(body.deviceAt, now, prev?.at || null);
        if (!day?.start?.at) {
            ({ day } = await startDay(db, { tenantId, employee, date: today, at, timeSource: source, deviceAt: body.deviceAt || null, fix, autoStarted: true }));
        }
        // No previous event means this check-in itself started the day:
        // there is no leg to measure.
        const leg = travelLeg(prev, at, fix);
        // What the fix itself gives away (lib/cloud/field/geo.js). Kept on the
        // visit for the office, outside checkIn, so the phone is never sent it.
        const device = describeDevice(req.headers);
        const warnings = locationWarnings({ kind: 'check_in', at, fix, prev, pin, others: fixesOfVisits(loaded.visits, visit._id), placeKey: placeKeyOf(visit), device })
            .map(w => ({ ...w, event: 'check_in', at }));

        const checkIn = {
            at, deviceAt: body.deviceAt || null, timeSource: source, fix,
            distanceM, offsite, offsiteReason: offsite ? offsiteReason : '',
            noFix: !fix, noFixReason: fix ? '' : noFixReason,
            travel: leg,
            device: device.label,
        };
        const set = { status: 'in_progress', checkIn, updatedAt: now };

        let pinned = false;
        if (!pin && fix && canPinFrom(fix) && client) {
            const geo = { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, source: 'first_check_in', setAt: now, setBy: { employeeId, name: employee.name } };
            await db.collection('tenant_clients').updateOne({ _id: client._id, geo: { $exists: false } }, { $set: { geo, updatedAt: now } });
            set['place.pin'] = { lat: fix.lat, lng: fix.lng };
            pinned = true;
        }

        const r = await db.collection(VISITS).updateOne({ _id: visit._id, status: 'planned' }, { $set: set, ...(warnings.length ? { $push: { warnings: { $each: warnings } } } : {}) });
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
        const fresh = await db.collection(VISITS).findOne({ _id: visit._id });
        return NextResponse.json({ success: true, visit: publicVisit(fresh), pinned, reopened, summary });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/check-in') }, { status: 500 });
    }
}
