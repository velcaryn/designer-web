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
/*
 * A pin read off a public map (OpenStreetMap, MapmyIndia) before anyone has
 * stood there. Such listings are usually right to a few tens of metres and
 * sometimes a street out, so a pin like this is held loosely: the fence is
 * APPROX_FENCE_M, Directions go by the place's name and address (Google
 * Maps finds its own listing), and the rep's first good check-in within the
 * fence replaces it with where they actually stood.
 */
export const APPROX_PIN_SOURCE = 'public_map';
export const APPROX_FENCE_M = 1000;
export const isApproxPin = (pin) => !!pin && (pin.source === APPROX_PIN_SOURCE || pin.approx === true);

export function offsiteCheck(fix, pin, radiusM = isApproxPin(pin) ? APPROX_FENCE_M : GEOFENCE_M) {
    const distance = haversineM(fix, pin);
    if (distance === null) return { distanceM: null, offsite: false };
    const credit = Math.min(Number(fix?.accuracy) || 0, MAX_CREDITED_ACCURACY_M);
    return { distanceM: Math.round(distance), offsite: distance - credit > radiusM };
}

/** Whether a fix is good enough to become a place's pin. */
export function canPinFrom(fix) {
    return !!fix && Number.isFinite(fix.accuracy) && fix.accuracy <= PIN_MAX_ACCURACY_M;
}

/* ── Location warnings ──────────────────────────────────────────────────────
 * A web page cannot read Android's mock-location flag or whether developer
 * options are on: only an installed app can. These are what the events give
 * away by themselves. Each is { code, text } for the office, stored beside
 * the visit or day, and never sent to the rep's phone. Evidence to weigh,
 * not proof: none of them stops a tap. */

/** Faster than this between two fixes, as the crow flies, is not travel. */
export const JUMP_KMH = 130;
/** ...and only over at least this far, after both accuracies, so GPS noise never counts. */
export const JUMP_MIN_M = 2000;
/** A fix this close to the place's map pin is where a location set by hand lands. */
export const ON_PIN_M = 1.5;

const distText = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const spanText = (min) => (min < 1 ? 'under a minute' : min < 60 ? `${Math.round(min)} min` : `${Math.floor(min / 60)} h ${Math.round(min % 60)} min`);

/**
 * locationWarnings({ kind, at, fix, prev, pin, others, placeKey, device, manual })
 *   kind      'check_in' | 'check_out' | 'day_start' | 'day_end'
 *   prev      { at, fix } of the event before, or null
 *   pin       the place's pin, or null
 *   others    [{ fix, at, placeKey, name }]: today's fixes at other visits
 *   device    describeDevice() of the request
 *   manual    a check-out whose time was typed in
 *
 *   computer  sent from a desktop browser, whose developer tools set any location
 *   jump      faster than JUMP_KMH since the previous fix, over JUMP_MIN_M or more
 *   repeat    exactly the coordinates given at another place today; real GPS
 *             never repeats itself to the last digit
 *   on_pin    within ON_PIN_M of the place's map pin
 *   left_far  a check-out, not typed in, beyond the geofence from the pin
 */
export function locationWarnings({ kind, at, fix, prev = null, pin: rawPin = null, others = [], placeKey = '', device = null, manual = false } = {}) {
    // A public-map pin is not where anyone stood: landing on it, or checking
    // out a street away from it, says nothing.
    const pin = isApproxPin(rawPin) ? null : rawPin;
    const out = [];
    if (device?.computer) out.push({ code: 'computer', text: `Sent from a computer (${device.label}), where a location can be set by hand` });
    if (!fix) return out;
    if (prev?.fix && prev.at && at) {
        const d = haversineM(prev.fix, fix);
        const slack = Math.min(Number(prev.fix.accuracy) || 0, MAX_CREDITED_ACCURACY_M) + Math.min(Number(fix.accuracy) || 0, MAX_CREDITED_ACCURACY_M);
        const moved = d === null ? 0 : d - slack;
        if (moved >= JUMP_MIN_M) {
            const minutes = Math.max(0, (new Date(at) - new Date(prev.at)) / 60000);
            const kmh = minutes > 0 ? (moved / 1000) / (minutes / 60) : Infinity;
            if (kmh > JUMP_KMH) {
                out.push({ code: 'jump', text: `Moved ${distText(moved)} in ${spanText(minutes)} since the last location${Number.isFinite(kmh) ? ` (${Math.round(kmh)} km/h)` : ''}` });
            }
        }
    }
    if (kind === 'check_in' || kind === 'check_out') {
        const same = (others || []).find(o => o?.fix && o.placeKey !== placeKey && o.fix.lat === fix.lat && o.fix.lng === fix.lng);
        if (same) out.push({ code: 'repeat', text: `Exactly the location given at ${same.name || 'another place'}${same.at ? ` at ${istTime(same.at)}` : ''}` });
        const fromPin = haversineM(fix, pin);
        if (fromPin !== null && fromPin <= ON_PIN_M) out.push({ code: 'on_pin', text: "Exactly on the place's map pin, where a location set by hand lands" });
        if (kind === 'check_out' && !manual && fromPin !== null) {
            const credit = Math.min(Number(fix.accuracy) || 0, MAX_CREDITED_ACCURACY_M);
            if (fromPin - credit > GEOFENCE_M) out.push({ code: 'left_far', text: `Checked out ${distText(fromPin)} from the place` });
        }
    }
    return out;
}

/** Today's fixes at a rep's visits, for locationWarnings' `others`. */
export function fixesOfVisits(visits, exceptId = null) {
    const out = [];
    for (const v of visits || []) {
        if (exceptId && String(v._id) === String(exceptId)) continue;
        const placeKey = String(v.clientId || v.place?.name || v._id);
        for (const e of [v.checkIn, v.checkOut]) {
            if (e?.fix) out.push({ fix: e.fix, at: e.at || null, placeKey, name: v.place?.name || '' });
        }
    }
    return out;
}

/** Where a visit is, for comparing fixes: the customer, else the place name. */
export const placeKeyOf = (v) => String(v?.clientId || v?.place?.name || v?._id || '');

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

/**
 * Directions to a place: to its pin when someone has stood there or pasted its
 * Google Maps link, else its saved link, else its name and address (which is
 * also how a public-map pin is reached: Google's own listing beats a guess).
 */
export function directionsLink(place) {
    if (!place) return '';
    const pin = place.geo || place.pin;
    if (pin && !isApproxPin(pin) && Number.isFinite(Number(pin.lat)) && Number.isFinite(Number(pin.lng))) {
        return `https://www.google.com/maps/dir/?api=1&destination=${Number(pin.lat)},${Number(pin.lng)}`;
    }
    // The Google Maps link the place was made from, when there is no pin: by
    // the same host rule as everywhere else, so it can only ever open Maps.
    if (typeof place.mapsUrl === 'string' && mapsLinkKind(place.mapsUrl)) return place.mapsUrl.replace(/^http:/i, 'https:');
    const q = [place.name, place.address].filter(Boolean).join(', ');
    return q ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}` : '';
}
