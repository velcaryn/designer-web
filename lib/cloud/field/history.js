/**
 * A rep's own past visits: what he entered at each place, found again by date
 * or by hospital. Everything here is scoped by tenant and by the rep's own
 * employee id, taken from his session, never from the request.
 *
 * Used by the History screen (GET /api/cloud/field/history), by the visit
 * screen ("earlier visits here") and by Today ("last visit"), so that before
 * walking into a hospital he can read what he wrote the last time.
 */
import { VISITS } from '@/lib/cloud/field/server';

export { HISTORY_PAGE, historyMatch, historyRow, searchWords } from '@/lib/cloud/field/historyRules';
import { clip, historyRow, SNIPPET_CHARS } from '@/lib/cloud/field/historyRules';

/** The latest completed visit to each of these places before `beforeDate`: Map of clientId to a short summary. */
export async function lastVisitsTo(db, { tenantId, employeeId, clientIds, beforeDate }) {
    const ids = [...new Set((clientIds || []).map(String).filter(Boolean))];
    if (!ids.length) return new Map();
    const rows = await db.collection(VISITS).aggregate([
        { $match: { tenantId, employeeId: String(employeeId), clientId: { $in: ids }, status: 'completed', date: { $lt: beforeDate } } },
        { $sort: { date: -1, seq: -1 } },
        { $group: { _id: '$clientId', v: { $first: '$$ROOT' } } },
    ]).toArray();
    return new Map(rows.map(r => [r._id, {
        visitId: String(r.v._id), date: r.v.date, outcome: r.v.outcome || '', notes: clip(r.v.notes, SNIPPET_CHARS),
    }]));
}

/** Earlier completed visits to one place by this rep, newest first. */
export async function earlierVisitsTo(db, { tenantId, employeeId, clientId, excludeId, onOrBefore, limit = 6 }) {
    if (!clientId) return [];
    const rows = await db.collection(VISITS)
        .find({ tenantId, employeeId: String(employeeId), clientId: String(clientId), status: 'completed', _id: { $ne: excludeId }, date: { $lte: onOrBefore } })
        .sort({ date: -1, seq: -1 }).limit(limit).toArray();
    return rows.map(historyRow);
}
