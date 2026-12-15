/**
 * Field sales vocabulary and request sanitizers. Pure and client-safe: the
 * phone app, the dashboard and the routes all import from here, so a place
 * type or an outcome means the same thing on every screen.
 */

export const PLACE_TYPES = [
    { key: 'hospital', label: 'Hospital', icon: '🏥' },
    { key: 'clinic', label: 'Clinic', icon: '🩺' },
    { key: 'pharmacy', label: 'Pharmacy', icon: '💊' },
    { key: 'doctor', label: 'Doctor', icon: '👨‍⚕️' },
    { key: 'other', label: 'Other', icon: '📍' },
];
export const PLACE_TYPE_KEYS = PLACE_TYPES.map(t => t.key);
export const placeTypeOf = (key) => PLACE_TYPES.find(t => t.key === key) || PLACE_TYPES[PLACE_TYPES.length - 1];

/** What came of a visit. Required at check-out. */
export const OUTCOMES = [
    { key: 'order', label: 'Order taken' },
    { key: 'follow_up', label: 'Follow-up needed' },
    { key: 'info', label: 'Product info shared' },
    { key: 'not_met', label: 'Person not available' },
    { key: 'not_interested', label: 'Not interested' },
];
export const OUTCOME_KEYS = OUTCOMES.map(o => o.key);
export const outcomeLabel = (key) => OUTCOMES.find(o => o.key === key)?.label || '';

export const VISIT_STATUSES = ['planned', 'in_progress', 'completed', 'skipped'];

export const MAX_STOPS_PER_DAY = 40;
export const MAX_PHOTOS_PER_VISIT = 4;
export const MAX_CONTACTS_PER_VISIT = 5;
/** Decoded bytes. The phone sends ~120 KB JPEGs; anything near this is not a downscaled photo. */
export const MAX_PHOTO_BYTES = 400 * 1024;

const str = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const text = (v, max = 2000) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').trim().slice(0, max);

export function sanitizePlaceType(v) {
    return PLACE_TYPE_KEYS.includes(v) ? v : 'other';
}

/** People met at a visit: name required, the rest optional. */
export function sanitizeContacts(raw) {
    return (Array.isArray(raw) ? raw : []).slice(0, MAX_CONTACTS_PER_VISIT).map(c => ({
        name: str(c?.name, 100),
        designation: str(c?.designation, 100),
        phone: str(c?.phone, 20).replace(/[^\d+\-\s]/g, ''),
        email: str(c?.email, 200).toLowerCase(),
    })).filter(c => c.name || c.phone);
}

export function sanitizeNotes(v) {
    return text(v, 2000);
}

export function sanitizeReason(v) {
    return str(v, 300);
}

/** A new place typed on the phone or in the planner. */
export function sanitizeNewPlace(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
        name: str(r.name, 200),
        placeType: sanitizePlaceType(r.placeType),
        area: str(r.area, 100),
        address: text(r.address, 500),
        phone: str(r.phone, 20),
        contactPerson: str(r.contactPerson, 100),
    };
}

/**
 * The items a quote cannot go out without. A quote reaches the customer as
 * soon as it is made, so every line needs a selling price; an invoice waits
 * for the office, which prices it when issuing it. lines: [{ name, price }].
 */
export function missingQuotePrices(docType, lines) {
    if (docType !== 'Quote') return [];
    return (Array.isArray(lines) ? lines : []).filter(l => !(Number(l?.price) > 0)).map(l => l?.name || 'An item');
}

export function unpricedQuoteMessage(names) {
    const list = Array.isArray(names) ? names : [];
    const shown = list.slice(0, 2).join(', ') + (list.length > 2 ? ` and ${list.length - 2} more` : '');
    return `${shown} ${list.length === 1 ? 'has' : 'have'} no selling price yet, so this cannot go out as a quote. Send it as an invoice and the office will price it, or ask the office to set the price in Items.`;
}

/** Minutes as "1 h 05 min" / "38 min" ("m" would read as metres beside a distance). */
export function formatMinutes(min) {
    if (min === null || min === undefined || !Number.isFinite(Number(min))) return '-';
    const m = Math.max(0, Math.round(Number(min)));
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/** Kilometres to one decimal, or metres under one km. */
export function formatDistance(km) {
    if (km === null || km === undefined || !Number.isFinite(Number(km))) return '-';
    const k = Number(km);
    return k < 1 ? `${Math.round(k * 1000)} m` : `${(Math.round(k * 10) / 10).toFixed(1)} km`;
}

export function formatRupees(n) {
    const v = Number(n) || 0;
    return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}
