import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey, isDayKey, sanitizeFix } from '@/lib/cloud/field/geo';
import { eventTime, minutesBetween } from '@/lib/cloud/field/metrics';
import { sanitizeContacts, sanitizeNotes, OUTCOME_KEYS, outcomeLabel, formatMinutes, formatDistance, formatRupees } from '@/lib/cloud/field/constants';
import { VISITS, refreshDayTotals, publicVisit, rememberContacts } from '@/lib/cloud/field/server';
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
 *   { fix, deviceAt, outcome, notes?, contacts?, nextFollowUp?, leftAt? }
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

        const contacts = body.contacts !== undefined ? sanitizeContacts(body.contacts) : (visit.contacts || []);
        const set = {
            status: 'completed',
            outcome,
            notes: body.notes !== undefined ? sanitizeNotes(body.notes) : (visit.notes || ''),
            contacts,
            nextFollowUp: body.nextFollowUp !== undefined ? (isDayKey(body.nextFollowUp) ? body.nextFollowUp : null) : (visit.nextFollowUp || null),
            checkOut: { at, deviceAt: body.deviceAt || null, timeSource: source, fix: sanitizeFix(body.fix), manual },
            onSiteMin: minutesBetween(checkInAt, at),
            updatedAt: now,
        };
        const r = await db.collection(VISITS).updateOne({ _id: visit._id, status: 'in_progress' }, { $set: set });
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
        if (visit.checkIn?.offsite) flags.push(`⚠ Checked in ${formatDistance((visit.checkIn.distanceM || 0) / 1000)} from the pin: "${visit.checkIn.offsiteReason}"`);
        if (visit.checkIn?.noFix) flags.push(`⚠ Checked in without location: "${visit.checkIn.noFixReason}"`);
        if (manual) flags.push('⚠ Check-out time typed in');
        const met = contacts.length ? `Met ${contacts.map(c => c.designation ? `${c.name} (${c.designation})` : c.name).join(', ')}.` : '';

        await notify(db, {
            tenantId, audience: 'admins', kind: 'visit_completed',
            title: `✅ ${employee.name} completed ${visit.place?.name || 'a visit'}`,
            body: [`${bits.join(' · ')}.`, met, `${s.done} of ${s.total} visits done today.`, ...flags].filter(Boolean).join('\n'),
            link: `/cloud/dashboard/field?visit=${visit._id}`,
            refs: { visitId: String(visit._id), employeeId, date: visit.date },
            actor: { employeeId, name: employee.name },
        });

        const next = visit.date === today
            ? await db.collection(VISITS).find({ tenantId, employeeId, date: today, status: 'planned' }).sort({ seq: 1 }).limit(1).next()
            : null;
        return NextResponse.json({ success: true, visit: publicVisit(fresh), summary: s, next: next ? publicVisit(next) : null });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/check-out') }, { status: 500 });
    }
}
