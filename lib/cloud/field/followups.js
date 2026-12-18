/**
 * Open follow-ups, for the office: every completed "Follow-up needed" visit
 * that nothing has answered yet. The rules are in followupRules.js.
 */
import { addDays } from './geo';
import { VISITS } from './server';
import { FOLLOW_UP_WINDOW_DAYS, openFollowUpsFrom } from './followupRules.js';

/** The open follow-ups of every rep (or one), as of a day. */
export async function openFollowUps(db, tenantId, { asOf, employeeId = null }) {
    const since = addDays(asOf, -FOLLOW_UP_WINDOW_DAYS);
    const q = { tenantId, status: 'completed', outcome: 'follow_up', date: { $gte: since, $lte: asOf } };
    if (employeeId) q.employeeId = employeeId;
    const sources = await db.collection(VISITS).find(q, {
        projection: { clientId: 1, date: 1, place: 1, notes: 1, nextFollowUp: 1, contacts: 1, employeeId: 1, employeeName: 1, office: 1, followUpClosed: 1, checkOut: 1 },
    }).toArray();
    if (!sources.length) return [];
    const clients = [...new Set(sources.map(v => String(v.clientId || '')).filter(Boolean))];
    const others = await db.collection(VISITS).find(
        { tenantId, clientId: { $in: clients }, date: { $gte: since } },
        { projection: { clientId: 1, date: 1, status: 1 } },
    ).toArray();
    return openFollowUpsFrom(sources, others, asOf);
}
