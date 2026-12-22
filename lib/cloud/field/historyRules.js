/**
 * The rules of a rep's history, with no database in them, so check:field can
 * run them: which visits a search finds, and what a list row carries.
 */
export const HISTORY_PAGE = 30;
export const NOTE_CHARS = 700;
export const SNIPPET_CHARS = 160;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words typed, at most five, each cut to something a person types. */
export function searchWords(q) {
    return String(q || '').toLowerCase().split(/\s+/).map(w => w.trim().slice(0, 40)).filter(Boolean).slice(0, 5);
}

/** Every word must be found in the place, its area, the notes or a person met. */
export function historyMatch({ tenantId, employeeId, q, date, statuses }) {
    const match = { tenantId, employeeId: String(employeeId), status: { $in: statuses } };
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) match.date = date;
    const words = searchWords(q);
    if (words.length) {
        match.$and = words.map(w => {
            const re = new RegExp(escapeRegex(w), 'i');
            return { $or: [{ 'place.name': re }, { 'place.area': re }, { notes: re }, { 'contacts.name': re }, { 'contacts.designation': re }] };
        });
    }
    return match;
}

export const clip = (s, n) => {
    const t = String(s || '').trim();
    return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** A past visit as a list row. No coordinates, no warnings: what he wrote, and when. */
export function historyRow(v) {
    return {
        _id: String(v._id),
        date: v.date,
        seq: v.seq,
        status: v.status,
        clientId: v.clientId || null,
        place: { name: v.place?.name || '', type: v.place?.type || '', area: v.place?.area || '' },
        outcome: v.outcome || '',
        notes: clip(v.notes, NOTE_CHARS),
        people: (v.contacts || []).map(c => ({ name: c.name || '', designation: c.designation || '', phone: c.phone || '' })).slice(0, 6),
        onSiteMin: v.onSiteMin ?? null,
        in: v.checkIn?.at || null,
        out: v.checkOut?.at || null,
        nextFollowUp: v.nextFollowUp || null,
        skipReason: v.skipReason || '',
        documents: (v.documents || []).length,
        photos: (v.photos || []).length,
        editedAt: v.editedAt || null,
    };
}

