/**
 * The rules of an open follow-up, pure (check:field tests them; followups.js
 * reads the database and applies them). A follow-up is a completed visit whose
 * outcome was "Follow-up needed". It is answered when the place is visited
 * again (a completed visit there on a later day, by any rep) or when the
 * office marks it done; merely planned again, it stays open and says for when.
 */
export const FOLLOW_UP_WINDOW_DAYS = 60;

/** Whole days from a to b, both IST day keys. */
export function daysBetween(a, b) {
    return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/**
 * When a follow-up is due, as the office reads it.
 * kind: overdue, today, soon (within 3 days), later, or none (no date was set).
 */
export function dueState(due, asOf) {
    if (!due) return { kind: 'none', days: null };
    const d = daysBetween(asOf, due);
    if (d < 0) return { kind: 'overdue', days: -d };
    if (d === 0) return { kind: 'today', days: 0 };
    return { kind: d <= 3 ? 'soon' : 'later', days: d };
}

const metOf = (contacts) => (contacts || [])
    .map(c => [c.name, c.designation].filter(Boolean).join(', ') || c.phone || '')
    .filter(Boolean);

/**
 * sources: completed follow_up visits; others: every visit at those places
 * (any date, any status). Returns the open ones, latest per place, the most
 * urgent first: overdue, today, no date, then by date.
 */
export function openFollowUpsFrom(sources, others, asOf) {
    const byClient = new Map();
    for (const v of sources) {
        const key = String(v.clientId || '');
        if (!key || v.followUpClosed?.at) continue;
        const prev = byClient.get(key);
        if (!prev || v.date > prev.date || (v.date === prev.date && String(v.checkOut?.at || '') > String(prev.checkOut?.at || ''))) byClient.set(key, v);
    }
    const out = [];
    for (const [client, v] of byClient) {
        const after = others.filter(x => String(x.clientId) === client && x.date > v.date && String(x._id) !== String(v._id));
        if (after.some(x => x.status === 'completed')) continue; // visited again: answered
        const next = after.filter(x => x.status === 'planned' || x.status === 'in_progress').sort((a, b) => a.date.localeCompare(b.date))[0] || null;
        const due = v.nextFollowUp || null;
        out.push({
            visitId: String(v._id),
            clientId: client,
            employeeId: v.employeeId,
            employeeName: v.employeeName || '',
            place: { name: v.place?.name || '', type: v.place?.type || '', area: v.place?.area || '', phone: v.place?.phone || '' },
            visitDate: v.date,
            due,
            dueState: dueState(due, asOf),
            planned: next ? { date: next.date, visitId: String(next._id), status: next.status } : null,
            notes: String(v.notes || ''),
            met: metOf(v.contacts),
            officeNote: v.office?.note || '',
        });
    }
    const rank = { overdue: 0, today: 1, none: 2, soon: 3, later: 4 };
    return out.sort((a, b) => (rank[a.dueState.kind] - rank[b.dueState.kind])
        || String(a.due || a.visitDate).localeCompare(String(b.due || b.visitDate))
        || a.place.name.localeCompare(b.place.name));
}

