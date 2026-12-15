/**
 * Field sales: positions, distances and the business day. Pure, shared by the
 * server routes, the phone app and scripts/check-field.mjs.
 *
 * A position ("fix") is what the phone's GPS reported at a tap: latitude,
 * longitude and the accuracy radius in metres. Nothing here tracks anyone:
 * fixes exist only for Start day, Check in, Check out and End day.
 */
import { mapsLinkKind } from './mapsLink.js';

/** A check-in this far from the place's pin, after allowing for GPS error, is flagged. */
export const GEOFENCE_M = 300;
/** GPS error credited against the distance is capped, so a vague fix cannot excuse any distance. */
export const MAX_CREDITED_ACCURACY_M = 500;
/** A place is pinned from a check-in only when the fix is at least this good. */
export const PIN_MAX_ACCURACY_M = 150;

const EARTH_RADIUS_M = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in metres between two { lat, lng }. Straight line, not road. */
export function haversineM(a, b) {
    if (!a || !b) return null;
    const lat1 = Number(a.lat), lng1 = Number(a.lng), lat2 = Number(b.lat), lng2 = Number(b.lng);
    if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return null;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A fix from the request, or null. Coordinates to 6 places (about 10 cm), accuracy in whole metres. */
export function sanitizeFix(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lat = Number(raw.lat), lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    if (lat === 0 && lng === 0) return null;
    const acc = Number(raw.accuracy);
    return {
        lat: Math.round(lat * 1e6) / 1e6,
        lng: Math.round(lng * 1e6) / 1e6,
        accuracy: Number.isFinite(acc) && acc >= 0 ? Math.min(Math.round(acc), 100000) : null,
    };
}

/**
 * How far a check-in fix is from the place's pin, and whether that is off
 * site: distance minus the GPS error (capped) still beyond the geofence.
 * No pin means nothing to compare with: { distanceM: null, offsite: false }.
 */
export function offsiteCheck(fix, pin, radiusM = GEOFENCE_M) {
    const distance = haversineM(fix, pin);
    if (distance === null) return { distanceM: null, offsite: false };
    const credit = Math.min(Number(fix?.accuracy) || 0, MAX_CREDITED_ACCURACY_M);
    return { distanceM: Math.round(distance), offsite: distance - credit > radiusM };
}

/** Whether a fix is good enough to become a place's pin. */
export function canPinFrom(fix) {
    return !!fix && Number.isFinite(fix.accuracy) && fix.accuracy <= PIN_MAX_ACCURACY_M;
}

/* ── The business day, in India Standard Time ──────────────────────────────
 * Netlify runs in UTC: 2 a.m. IST is still "yesterday" there. Every day key
 * is therefore computed in Asia/Kolkata explicitly, never from server time. */

export const FIELD_TIME_ZONE = 'Asia/Kolkata';
const DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: FIELD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const TIME_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: FIELD_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** 'YYYY-MM-DD' in IST for an instant. */
export function istDayKey(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    return DAY_FMT.format(d);
}

/** 'HH:MM' (24 hour) in IST for an instant. */
export function istTime(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return '';
    return TIME_FMT.format(d);
}

/** A well-formed day key that names a real calendar date. */
export function isDayKey(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** The day key `n` days after `key` (n may be negative). */
export function addDays(key, n) {
    const d = new Date(`${key}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** Every day key from `from` to `to`, inclusive, at most `max` of them. */
export function dayKeysBetween(from, to, max = 93) {
    const out = [];
    for (let k = from; k <= to && out.length < max; k = addDays(k, 1)) out.push(k);
    return out;
}

/** 'YYYY-MM' -> { from, to } day keys for that month, or null. */
export function monthKeys(month) {
    if (typeof month !== 'string' || !/^\d{4}-\d{2}$/.test(month)) return null;
    const [y, m] = month.split('-').map(Number);
    if (m < 1 || m > 12) return null;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/** A Google Maps link to a fix or pin: opens the Maps app on a phone. Coordinates only, no address. */
export function mapsLink(p) {
    if (!p || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lng))) return '';
    return `https://www.google.com/maps/search/?api=1&query=${Number(p.lat)},${Number(p.lng)}`;
}

/** Directions to a place: to its pin when it has one, else its saved Google Maps link, else its name and address. */
export function directionsLink(place) {
    if (!place) return '';
    const pin = place.geo || place.pin;
    if (pin && Number.isFinite(Number(pin.lat)) && Number.isFinite(Number(pin.lng))) {
        return `https://www.google.com/maps/dir/?api=1&destination=${Number(pin.lat)},${Number(pin.lng)}`;
    }
    // The Google Maps link the place was made from, when there is no pin: by
    // the same host rule as everywhere else, so it can only ever open Maps.
    if (typeof place.mapsUrl === 'string' && mapsLinkKind(place.mapsUrl)) return place.mapsUrl.replace(/^http:/i, 'https:');
    const q = [place.name, place.address].filter(Boolean).join(', ');
    return q ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}` : '';
}
