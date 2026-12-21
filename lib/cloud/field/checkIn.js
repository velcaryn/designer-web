/**
 * Field sales: a check-in's location, applied on the server.
 *
 * A check-in is two steps on the phone, so the rep is never kept waiting on
 * the GPS. The tap records the arrival at once (check-in with fixLater):
 * the time, the leg's minutes, the visit open. The phone then reads the GPS
 * in the background and sends it (check-in/location), and this is where the
 * reading is judged: the distance from the place's pin, off-site or not, the
 * leg's kilometres, a first pin for a place that has none, and the location
 * warnings. Far from the pin is recorded and flagged at once; the reason is
 * asked for afterwards and added when the rep gives it.
 *
 * The one-step check-in (a fix sent with the tap, as older phones still do)
 * uses the same judgement through judgeFix().
 */
import { ObjectId } from 'mongodb';
import { offsiteCheck, canPinFrom, locationWarnings, fixesOfVisits, placeKeyOf, isApproxPin, APPROX_PIN_SOURCE } from './geo.js';
import { travelLeg, previousEvent } from './metrics.js';
import { formatMinutes, formatDistance } from './constants.js';

/** The place's pin, read fresh: an earlier visit today may have set it. */
export async function placePin(db, tenantId, visit) {
    const client = visit.clientId && ObjectId.isValid(String(visit.clientId))
        ? await db.collection('tenant_clients').findOne({ _id: new ObjectId(String(visit.clientId)), tenantId }, { projection: { geo: 1 } })
        : null;
    return { client, pin: client?.geo && Number.isFinite(client.geo.lat) ? client.geo : null };
}

/**
 * What a check-in fix says, against the place's pin and the day so far.
 * Returns { distanceM, offsite, leg, warnings, canPin }.
 */
export function judgeFix({ fix, pin, day, visits, visit, at, device }) {
    const { distanceM, offsite } = fix ? offsiteCheck(fix, pin) : { distanceM: null, offsite: false };
    const prev = previousEvent(day, visits, visit._id, at);
    const leg = travelLeg(prev, at, fix);
    const warnings = locationWarnings({ kind: 'check_in', at, fix, prev, pin, others: fixesOfVisits(visits, visit._id), placeKey: placeKeyOf(visit), device })
        .map(w => ({ ...w, event: 'check_in', at }));
    // No pin yet, or a public-map one the rep is now standing within reach of.
    const canPin = !!fix && canPinFrom(fix) && (!pin || (isApproxPin(pin) && !offsite));
    return { distanceM, offsite, leg, warnings, canPin };
}

/** Pin a place from a good first fix, unless someone pinned it meanwhile (a public-map pin gives way). Returns whether it was. */
export async function pinPlace(db, client, fix, employee, employeeId, now = new Date()) {
    if (!client) return false;
    const geo = { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, source: 'first_check_in', setAt: now, setBy: { employeeId, name: employee.name } };
    const r = await db.collection('tenant_clients').updateOne(
        { _id: client._id, $or: [{ geo: { $exists: false } }, { 'geo.source': APPROX_PIN_SOURCE }] },
        { $set: { geo, updatedAt: now, ...(isApproxPin(client.geo) ? { geoPublicMap: client.geo } : {}) } },
    );
    return r.modifiedCount === 1;
}

/** The check-in alert's text: who, where, when, and the leg into it. */
export function checkInAlert({ employee, visit, at, leg, summary, timeText }) {
    const bits = [`At ${timeText}`];
    if (leg && Number.isFinite(leg.minutes)) bits.push(`${formatMinutes(leg.minutes)}${Number.isFinite(leg.km) ? `, ${formatDistance(leg.km)}` : ''} ${leg.from === 'day_start' ? 'since the day started' : 'since the last visit'}`);
    return {
        title: `📍 ${employee.name} checked in at ${visit.place?.name || 'a visit'}`,
        body: [`${bits.join(' · ')}.`, summary ? `${summary.done} of ${summary.total} visits done so far today.` : ''].filter(Boolean).join('\n'),
        at,
    };
}
