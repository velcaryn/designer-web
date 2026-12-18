import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey, addDays } from '@/lib/cloud/field/geo';
import { sanitizeReason, MAX_STOPS_PER_DAY } from '@/lib/cloud/field/constants';
import { VISITS, visitableClient, placeSnapshot, publicVisit, loadDay } from '@/lib/cloud/field/server';
import { fieldReps } from '@/lib/cloud/field/admin';
import { notify } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

async function gate(req) {
    const user = await getCloudUser(req);
    if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
    const denied = permissionDenied(user, 'field');
    if (denied) return { error: denied };
    return { user, db: await getCloudDb() };
}

async function repFor(db, tenantId, employeeId) {
    const reps = await fieldReps(db, tenantId);
    return reps.find(r => r.employeeId === String(employeeId)) || null;
}

const FOLLOW_UP_LOOKBACK_DAYS = 30;

/**
 * Follow-ups a rep owes on a day: his completed visits whose outcome was
 * "Follow-up needed" and whose follow-up date is that day or earlier (or was
 * never set, from the last few days), unless the place has been planned for
 * him again since, or the office marked it done. One already in this day's plan comes back with
 * inPlan: true, so the planner can say so.
 */
async function followUpsDue(db, tenantId, employeeId, date, dayVisits) {
    const since = addDays(date, -FOLLOW_UP_LOOKBACK_DAYS);
    const sources = await db.collection(VISITS).find(
        { tenantId, employeeId, status: 'completed', outcome: 'follow_up', date: { $gte: since, $lt: date }, followUpClosed: null },
        { projection: { clientId: 1, date: 1, place: 1, notes: 1, nextFollowUp: 1, contacts: 1, employeeName: 1 } },
    ).sort({ date: -1 }).toArray();
    const due = sources.filter(v => v.clientId && (v.nextFollowUp ? v.nextFollowUp <= date : v.date >= addDays(date, -7)));
    if (!due.length) return [];
    const later = await db.collection(VISITS).find(
        { tenantId, employeeId, clientId: { $in: [...new Set(due.map(v => v.clientId))] }, date: { $gt: due[due.length - 1].date } },
        { projection: { clientId: 1, date: 1 } },
    ).toArray();
    const inPlan = new Set(dayVisits.map(v => String(v.clientId)));
    const seen = new Set();
    const out = [];
    for (const v of due) {
        const client = String(v.clientId);
        if (seen.has(client)) continue; // the latest visit speaks for the place
        seen.add(client);
        const again = later.filter(x => String(x.clientId) === client && x.date > v.date);
        const here = inPlan.has(client);
        if (again.some(x => x.date !== date) && !here) continue; // already planned on another day
        out.push({
            visitId: String(v._id), clientId: client, date: v.date, due: v.nextFollowUp || null,
            name: v.place?.name || '', type: v.place?.type || '', area: v.place?.area || '',
            notes: String(v.notes || '').slice(0, 240),
            met: (v.contacts || []).map(c => c.designation ? `${c.name} (${c.designation})` : c.name).filter(Boolean).join(', '),
            inPlan: here,
        });
    }
    return out;
}

/** GET /api/cloud/erp/field/plans?employeeId=&date= - one rep's stops for a day, and the follow-ups due on it. */
export async function GET(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        const { user, db } = g;
        const sp = new URL(req.url).searchParams;
        const date = isDayKey(sp.get('date')) ? sp.get('date') : istDayKey();
        const rep = await repFor(db, user.tenantId, sp.get('employeeId'));
        if (!rep) return NextResponse.json({ error: 'Choose a field rep.' }, { status: 400 });
        const { visits } = await loadDay(db, user.tenantId, rep.employeeId, date);
        const followUps = await followUpsDue(db, user.tenantId, rep.employeeId, date, visits);
        return NextResponse.json({ date, rep, visits: visits.map(publicVisit), followUps });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/plans') }, { status: 500 });
    }
}

/** The earlier visit a new stop follows up, checked: same workspace, same place, an earlier day. */
async function followUpOf(db, tenantId, visitId, clientId, date) {
    if (!visitId || !ObjectId.isValid(String(visitId))) return null;
    const v = await db.collection(VISITS).findOne(
        { _id: new ObjectId(String(visitId)), tenantId, clientId, date: { $lt: date } },
        { projection: { date: 1, outcome: 1, notes: 1 } },
    );
    return v ? { visitId: String(v._id), date: v.date, outcome: v.outcome || '', notes: String(v.notes || '').slice(0, 240) } : null;
}

/**
 * PUT /api/cloud/erp/field/plans { employeeId, date, stops: [{ visitId?, clientId, purpose, followUpOf? }] }
 *
 * The day's stops as the planner shows them, in order. A stop with a visitId
 * is kept and moved to its place (its note editable while not started); one
 * without is added. A planned stop left out is removed. A stop the rep has
 * already checked into, finished or skipped is never removed or rewritten:
 * it is history, and keeps its place at the end if it was left out.
 * followUpOf, on a new stop, is the earlier visit it follows up (from the
 * follow-ups due); the stop carries it so the rep and the board see why.
 */
export async function PUT(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        const { user, db } = g;
        const tenantId = user.tenantId;
        const body = await req.json().catch(() => ({}));
        if (!isDayKey(body.date)) return NextResponse.json({ error: 'Choose a date.' }, { status: 400 });
        if (body.date < istDayKey()) return NextResponse.json({ error: 'A past day cannot be planned.' }, { status: 400 });
        const rep = await repFor(db, tenantId, body.employeeId);
        if (!rep) return NextResponse.json({ error: 'Choose a field rep.' }, { status: 400 });
        const stops = Array.isArray(body.stops) ? body.stops.slice(0, MAX_STOPS_PER_DAY) : [];

        const { visits } = await loadDay(db, tenantId, rep.employeeId, body.date);
        const byId = new Map(visits.map(v => [String(v._id), v]));
        const keep = new Set();
        const now = new Date();
        let seq = 0;
        let added = 0;
        const seenClients = new Set();
        for (const s of stops) {
            const purpose = sanitizeReason(s?.purpose);
            const existing = s?.visitId ? byId.get(String(s.visitId)) : null;
            if (existing) {
                seq += 1;
                keep.add(String(existing._id));
                seenClients.add(String(existing.clientId));
                const set = { seq, updatedAt: now };
                if (existing.status === 'planned') set.purpose = purpose;
                await db.collection(VISITS).updateOne({ _id: existing._id }, { $set: set });
                continue;
            }
            const client = await visitableClient(db, tenantId, s?.clientId);
            if (!client || seenClients.has(String(client._id))) continue;
            seenClients.add(String(client._id));
            seq += 1;
            added += 1;
            const followUp = await followUpOf(db, tenantId, s?.followUpOf, String(client._id), body.date);
            const r = await db.collection(VISITS).insertOne({
                tenantId, employeeId: rep.employeeId, employeeName: rep.name, date: body.date, seq,
                planned: true, clientId: String(client._id), place: placeSnapshot(client), purpose,
                ...(followUp ? { followUp } : {}),
                status: 'planned', contacts: [], photos: [], documents: [],
                assignedBy: { userId: String(user.sub), name: user.name || user.username || '' },
                createdAt: now, updatedAt: now,
            });
            keep.add(String(r.insertedId));
        }
        let removed = 0;
        for (const v of visits) {
            if (keep.has(String(v._id))) continue;
            if (v.status === 'planned') {
                await db.collection(VISITS).deleteOne({ _id: v._id, status: 'planned' });
                removed += 1;
            } else {
                seq += 1;
                await db.collection(VISITS).updateOne({ _id: v._id }, { $set: { seq, updatedAt: now } });
            }
        }

        const after = await loadDay(db, tenantId, rep.employeeId, body.date);
        if ((added || removed) && rep.userId) {
            const when = body.date === istDayKey() ? 'today' : `for ${new Date(`${body.date}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}`;
            await notify(db, {
                tenantId, audience: { userId: rep.userId }, kind: 'plan_changed',
                title: `🗺 Your visits ${when} were updated`,
                body: `${after.visits.length} stop${after.visits.length === 1 ? '' : 's'}${added ? `, ${added} new` : ''}${removed ? `, ${removed} removed` : ''}.`,
                link: '/cloud/field', refs: { date: body.date },
            });
        }
        return NextResponse.json({ success: true, added, removed, visits: after.visits.map(publicVisit) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/erp/field/plans') }, { status: 500 });
    }
}

/** DELETE /api/cloud/erp/field/plans?visitId= - remove one stop the rep has not started. */
export async function DELETE(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        const { user, db } = g;
        const visitId = new URL(req.url).searchParams.get('visitId');
        if (!visitId || !ObjectId.isValid(visitId)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const r = await db.collection(VISITS).deleteOne({ _id: new ObjectId(visitId), tenantId: user.tenantId, status: 'planned' });
        if (!r.deletedCount) return NextResponse.json({ error: 'Only a stop the rep has not started can be removed.' }, { status: 409 });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/erp/field/plans') }, { status: 500 });
    }
}
