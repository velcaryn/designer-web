import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, isDayKey, isApproxPin } from '@/lib/cloud/field/geo';
import { daySummary } from '@/lib/cloud/field/metrics';
import { loadDay, publicVisit } from '@/lib/cloud/field/server';
import { notificationScope } from '@/lib/cloud/notify';
import { lastVisitsTo } from '@/lib/cloud/field/history';

export const dynamic = 'force-dynamic';

const pinOf = (p) => (p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) ? { lat: Number(p.lat), lng: Number(p.lng), ...(isApproxPin(p) ? { approx: true } : {}) } : null);

/**
 * Where each place is now, for the Map screen. A visit keeps a snapshot of
 * its place from when it was planned, so a place pinned since (by a later
 * check-in, or from a Maps link in the office) still has no pin on the
 * visit. The customer's own pin is the current one; the snapshot is the
 * fallback. Only for drawing: check-in keeps using its own rules.
 */
async function currentPins(db, tenantId, visits) {
    const ids = [...new Set(visits.map(v => String(v.clientId || '')).filter(id => ObjectId.isValid(id)))];
    if (!ids.length) return new Map();
    const rows = await db.collection('tenant_clients')
        .find({ tenantId, _id: { $in: ids.map(id => new ObjectId(id)) } }, { projection: { geo: 1 } })
        .toArray();
    return new Map(rows.map(c => [String(c._id), pinOf(c.geo)]).filter(([, p]) => p));
}

/**
 * GET /api/cloud/field/today[?date=YYYY-MM-DD] - the rep's day: the stops his
 * admin planned plus any he added, in order, with the running totals.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const asked = new URL(req.url).searchParams.get('date');
        const today = istDayKey();
        const date = isDayKey(asked) ? asked : today;
        const { day, visits } = await loadDay(db, user.tenantId, employeeId, date);
        const pins = await currentPins(db, user.tenantId, visits);
        // For each stop not yet done: when he was last there and what came of it.
        const last = await lastVisitsTo(db, { tenantId: user.tenantId, employeeId, clientIds: visits.filter(v => v.status === 'planned').map(v => v.clientId), beforeDate: date });
        const unread = await db.collection('erp_notifications').countDocuments({ ...notificationScope(user), readBy: { $ne: String(user.sub) } });
        return NextResponse.json({
            date,
            today,
            isToday: date === today,
            day: day ? { start: day.start || null, end: day.end || null, status: day.status } : null,
            visits: visits.map(v => ({ ...publicVisit(v), mapPin: pins.get(String(v.clientId)) || pinOf(v.place?.pin), lastVisit: last.get(String(v.clientId)) || null })),
            summary: daySummary(day, visits),
            unread,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/today') }, { status: 500 });
    }
}
