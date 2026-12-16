import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey, isDayKey, sanitizeFix, locationWarnings, fixesOfVisits, placeKeyOf } from '@/lib/cloud/field/geo';
import { describeDevice } from '@/lib/cloud/field/device';
import { eventTime, minutesBetween } from '@/lib/cloud/field/metrics';
import { sanitizeContacts, sanitizeNotes, OUTCOME_KEYS, outcomeLabel, formatMinutes, formatDistance, formatRupees } from '@/lib/cloud/field/constants';
import { VISITS, loadDay, refreshDayTotals, publicVisit, rememberContacts } from '@/lib/cloud/field/server';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/** 'HH:MM' today in IST, as an instant. */
function todayAtIst(hhmm, dayKey) {
    if (typeof hhmm !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null;
    const d = new Date(`${dayKey}T${hhmm}:00+05:30`);
    return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * POST /api/cloud/field/visits/[id]/check-out
 *   { fix | fixLater: true, deviceAt, outcome, notes?, contacts?, nextFollowUp?, leftAt? }
 *
 * Records leaving: time on site, what came of it (required), and the notes
 * and people met. `leftAt` ('HH:MM') is for a check-out forgotten at the door:
 * accepted between check-in and now, and flagged as typed in. Then the admins
 * are told, in the bell and on Telegram.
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
        if (visit.status === 'completed') return NextResponse.json({ success: true, already: true, visit: publicVisit(visit) });
        if (visit.status !== 'in_progress') return NextResponse.json({ error: 'Check in first.' }, { status: 409 });

        const body = await req.json().catch(() => ({}));
        const outcome = OUTCOME_KEYS.includes(body.outcome) ? body.outcome : (OUTCOME_KEYS.includes(visit.outcome) ? visit.outcome : '');
        if (!outcome) return NextResponse.json({ error: 'Choose what came of the visit before checking out.', code: 'outcome_required' }, { status: 400 });

        const now = new Date();
        const checkInAt = new Date(visit.checkIn.at);
        let at, source, manual = false;
        if (body.leftAt) {
            const typed = todayAtIst(body.leftAt, visit.date);
            if (!typed || typed < checkInAt || typed > now) {
                return NextResponse.json({ error: 'The time you left must be after you checked in and not in the future.' }, { status: 400 });
            }
            at = typed; source = 'typed'; manual = true;
        } else {
            ({ at, source } = eventTime(body.deviceAt, now, checkInAt));
        }

        // What the fix itself gives away, against the check-in and the
        // place's pin. Kept on the visit for the office; the phone is not sent it.
        // fixLater: the phone sends the GPS reading afterwards, to
        // check-out/location, so the rep is not kept at the door waiting on it.
        const fixLater = body.fixLater === true && !manual;
        const fix = fixLater ? null : sanitizeFix(body.fix);
        const device = describeDevice(req.headers);
        const client = visit.clientId && ObjectId.isValid(String(visit.clientId))
            ? await db.collection('tenant_clients').findOne({ _id: new ObjectId(String(visit.clientId)), tenantId }, { projection: { geo: 1 } })
            : null;
        const pin = client?.geo && Number.isFinite(client.geo.lat) ? client.geo : null;
        const { visits: dayVisits } = await loadDay(db, tenantId, employeeId, visit.date);
        const warnings = locationWarnings({
            kind: 'check_out', at, fix, prev: { at: visit.checkIn?.at, fix: visit.checkIn?.fix || null }, pin,
            others: fixesOfVisits(dayVisits, visit._id), placeKey: placeKeyOf(visit), device, manual,
        }).map(w => ({ ...w, event: 'check_out', at }));

        const contacts = body.contacts !== undefined ? sanitizeContacts(body.contacts) : (visit.contacts || []);
        const set = {
            status: 'completed',
            outcome,
            notes: body.notes !== undefined ? sanitizeNotes(body.notes) : (visit.notes || ''),
            contacts,
            nextFollowUp: body.nextFollowUp !== undefined ? (isDayKey(body.nextFollowUp) ? body.nextFollowUp : null) : (visit.nextFollowUp || null),
            checkOut: { at, deviceAt: body.deviceAt || null, timeSource: source, fix, ...(fixLater ? { fixPending: true } : {}), manual, device: device.label },
            onSiteMin: minutesBetween(checkInAt, at),
            updatedAt: now,
        };
        const r = await db.collection(VISITS).updateOne({ _id: visit._id, status: 'in_progress' }, { $set: set, ...(warnings.length ? { $push: { warnings: { $each: warnings } } } : {}) });
        if (!r.modifiedCount) return NextResponse.json({ error: 'This visit changed. Pull to refresh.' }, { status: 409 });

        await rememberContacts(db, tenantId, visit.clientId, contacts, employee.name);
        const today = istDayKey();
        const s = await refreshDayTotals(db, tenantId, employeeId, visit.date);
        const fresh = await db.collection(VISITS).findOne({ _id: visit._id });

        const leg = visit.checkIn?.travel;
        const bits = [`On site ${formatMinutes(set.onSiteMin)}`];
        if (leg && Number.isFinite(leg.minutes)) bits.push(`travel ${formatMinutes(leg.minutes)}${Number.isFinite(leg.km) ? `, ${formatDistance(leg.km)}` : ''}`);
        bits.push(outcomeLabel(outcome));
        const orders = (fresh.documents || []);
        if (orders.length) bits.push(`${orders.length} document${orders.length === 1 ? '' : 's'}, ${formatRupees(orders.reduce((x, d) => x + (Number(d.grandTotal) || 0), 0))}`);
        const flags = [];
        if (visit.checkIn?.offsite) flags.push(`⚠ Checked in ${formatDistance((visit.checkIn.distanceM || 0) / 1000)} from the pin${visit.checkIn.offsiteReason ? `: "${visit.checkIn.offsiteReason}"` : ', no reason given'}`);
        if (visit.checkIn?.fixPending) flags.push('⚠ The check-in location has not come in from the phone');
        if (visit.checkIn?.noFix) flags.push(`⚠ Checked in without location: "${visit.checkIn.noFixReason}"`);
        if (manual) flags.push('⚠ Check-out time typed in');
        for (const w of [...(visit.warnings || []), ...warnings]) flags.push(`⚠ ${w.text}`);
        const met = contacts.length ? `Met ${contacts.map(c => c.designation ? `${c.name} (${c.designation})` : c.name).join(', ')}.` : '';

        await notify(db, {
            tenantId, audience: 'admins', kind: 'visit_completed',
            title: `✅ ${employee.name} completed ${visit.place?.name || 'a visit'}`,
            body: [`${bits.join(' · ')}.`, met, `${s.done} of ${s.total} visits done today.`, ...flags].filter(Boolean).join('\n'),
            link: `/cloud/dashboard/field?visit=${visit._id}`,
            refs: { visitId: String(visit._id), employeeId, date: visit.date },
            actor: { employeeId, name: employee.name },
        }, { background: true });

        const next = visit.date === today
            ? await db.collection(VISITS).find({ tenantId, employeeId, date: today, status: 'planned' }).sort({ seq: 1 }).limit(1).next()
            : null;
        return NextResponse.json({ success: true, visit: publicVisit(fresh), summary: s, next: next ? publicVisit(next) : null });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/check-out') }, { status: 500 });
    }
}
