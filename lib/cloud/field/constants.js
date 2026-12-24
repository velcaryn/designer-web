/**
 * Field sales vocabulary and request sanitizers. Pure and client-safe: the
 * phone app, the dashboard and the routes all import from here, so a place
 * type or an outcome means the same thing on every screen.
 */
import { sanitizePin, sanitizeMapsUrl } from './mapsLink.js';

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

/** A place type read from a name ("Shifa Hospital", "Sri Ram Medicals"), or null when the name does not say. */
export function guessPlaceType(name) {
    const n = String(name || '').toLowerCase();
    if (/\bhospitals?\b|\bnursing home\b/.test(n)) return 'hospital';
    if (/\bclinics?\b|\bpolyclinic\b|\bhealth ?cent(?:re|er)\b|\bdiagnostics?\b/.test(n)) return 'clinic';
    if (/\bpharmacy\b|\bpharma\b|\bmedicals?\b|\bchemists?\b|\bdrugs?\b/.test(n)) return 'pharmacy';
    if (/^dr\.?\s/.test(n)) return 'doctor';
    return null;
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

/**
 * A new place typed on the phone or in the planner. geo and mapsUrl come from
 * a Google Maps link the form read (places/from-link): the pin is where Google
 * puts the place, so the first check-in is measured against it.
 */
export function sanitizeNewPlace(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
        name: str(r.name, 200),
        placeType: sanitizePlaceType(r.placeType),
        area: str(r.area, 100),
        address: text(r.address, 500),
        phone: str(r.phone, 20),
        contactPerson: str(r.contactPerson, 100),
        geo: sanitizePin(r.geo),
        mapsUrl: sanitizeMapsUrl(r.mapsUrl),
    };
}

/** A place's name or area as compared for duplicates: case, spacing and punctuation aside. */
export const placeKey = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Whether a place typed in as new is a customer already there: the same name
 * once case, spacing and punctuation are set aside ("Sri Ram", "sri ram",
 * "Sri. Ram"), in the same area unless either has none. Two branches of one
 * chain in different areas are two places.
 */
export function isSamePlace(typed, existing) {
    const name = placeKey(typed?.name);
    if (!name || name !== placeKey(existing?.name)) return false;
    const a = placeKey(typed?.area), b = placeKey(existing?.area);
    return !a || !b || a === b;
}

/**
 * A New place form after a Google Maps link was read (places/from-link):
 * empty boxes are filled, anything already typed is kept. The name is taken
 * when the box is empty or holds part of it ("kauvery" becomes "Kauvery
 * Hospital Tirunelveli"); the type follows the name when the name says.
 */
export function mergeLinkedPlace(form, p) {
    const typed = String(form?.name || '').trim().toLowerCase();
    const takeName = !!p?.name && (!typed || p.name.toLowerCase().includes(typed));
    return {
        ...form,
        name: takeName ? p.name : form.name,
        address: String(form?.address || '').trim() ? form.address : (p?.address || ''),
        area: String(form?.area || '').trim() ? form.area : (p?.area || ''),
        placeType: guessPlaceType(takeName ? p.name : form?.name) || form?.placeType,
    };
}

/** The pin and link fields for a new tenant_clients row made from sanitizeNewPlace(). */
export function placeLocationFields(p) {
    return {
        ...(p.geo ? { geo: { lat: p.geo.lat, lng: p.geo.lng, accuracy: null, source: 'maps_link', setAt: new Date() } } : {}),
        ...(p.mapsUrl ? { mapsUrl: p.mapsUrl } : {}),
    };
}

/**
 * The items a quote cannot go out without. A quote reaches the customer as
 * soon as it is made, so every line needs a selling price: the list price, or
 * one the rep types. An invoice waits for the office, which can price it when
 * issuing it. lines: [{ name, price }].
 */
export function missingQuotePrices(docType, lines) {
    if (docType !== 'Quote') return [];
    return (Array.isArray(lines) ? lines : []).filter(l => !(Number(l?.price) > 0)).map(l => l?.name || 'An item');
}

export function unpricedQuoteMessage(names) {
    const list = Array.isArray(names) ? names : [];
    const shown = list.slice(0, 2).join(', ') + (list.length > 2 ? ` and ${list.length - 2} more` : '');
    return `Enter a selling price for ${shown}. A quote goes to the customer straight away, so every item needs one.`;
}

/** A price above this, per unit, is a typing slip (one crore rupees). */
export const MAX_REP_PRICE = 10000000;

/**
 * A selling price the rep typed, per the line's unit, before GST.
 * { given: false } when the box was left empty (the list price applies);
 * { given: true, value } for a usable amount, rounded to the paisa;
 * { given: true, value: null } for anything else (zero, negative, not a
 * number, absurdly large), which the route refuses rather than quietly
 * replacing with the list price.
 */
export function repPrice(v) {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return { given: false, value: null };
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s₹]/g, ''));
    if (!Number.isFinite(n) || n <= 0 || n > MAX_REP_PRICE) return { given: true, value: null };
    return { given: true, value: Math.round(n * 100) / 100 };
}

/** A quote with no customer: the company's details, the items and the prices, for anyone. */
export const OPEN_QUOTE_LABEL = 'Open quote';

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

/** More than this in one day is a typing slip, not a day's travel. */
export const MAX_DAY_KM = 1000;

/**
 * The distance a rep gives when ending the day: { km, note }, or null when
 * nothing was entered. The box takes a number, and words too ("25 km", "about
 * 20 to 25"): the first number is the distance, to one decimal, and anything
 * beyond a plain number is kept in the note as it was typed. A number over
 * MAX_DAY_KM is not believed: km stays null and what was typed is kept, so
 * the office still sees it.
 */
export function readTravelled(rawKm, rawNote = '') {
    const typed = str(rawKm, 100);
    const said = /[\p{L}\p{N}]/u.test(typed) ? typed : '';
    const m = said.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/\d*[.,]?\d+/);
    const n = m ? Math.round(Number(m[0].replace(',', '.')) * 10) / 10 : null;
    const km = n !== null && n <= MAX_DAY_KM ? n : null;
    const plain = km !== null && /^[\d.,\s]+(?:kms?|kilomet(?:er|re)s?)?\.?$/i.test(said);
    const note = [plain ? '' : said, str(rawNote, 200)].filter(Boolean).join('. ');
    return km === null && !note ? null : { km, note };
}

/** The km a rep entered, as every screen shows it: "25 km", "12.5 km". Empty when no number was given. */
export function formatEnteredKm(km) {
    return Number.isFinite(km) ? `${km} km` : '';
}

/** What a rep entered on ending the day, as one line for the office. Empty when nothing was. */
export function enteredLine(summary, repName) {
    const who = String(repName || '').trim().split(/\s+/)[0] || 'the rep';
    const km = formatEnteredKm(summary?.enteredKm);
    const note = summary?.enteredNote || '';
    if (km) return `${km}, entered by ${who}${note ? `: “${note}”` : ''}`;
    return note ? `Km not given. Note from ${who}: “${note}”` : '';
}

export function formatRupees(n) {
    const v = Number(n) || 0;
    return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}
