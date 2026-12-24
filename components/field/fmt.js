/**
 * Display helpers for the field app. Times are shown in India time whatever
 * the phone's own clock zone, because every report and alert is in IST.
 */
export { formatMinutes, formatDistance, formatEnteredKm, enteredLine, readTravelled, MAX_DAY_KM, formatRupees, placeTypeOf, outcomeLabel, OUTCOMES, PLACE_TYPES, missingQuotePrices, unpricedQuoteMessage, repPrice, OPEN_QUOTE_LABEL } from '@/lib/cloud/field/constants';
import { formatRupees as rupees } from '@/lib/cloud/field/constants';

/** A document's amount, or "Price to be set" for an invoice the office has not priced yet. */
export function docAmount(d) {
    if (!(Number(d?.grandTotal) > 0) && (d?.approval === 'pending' || d?.approval === 'sent_back')) return 'Price to be set';
    return rupees(d?.grandTotal);
}

const TZ = 'Asia/Kolkata';

export function timeIST(at) {
    if (!at) return '';
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }).replace(' ', ' ');
}

/** 2026-12-15 as "Tue, 15 Dec". */
export function dayLabel(dayKey, { long = false } = {}) {
    if (!dayKey) return '';
    const d = new Date(`${dayKey}T12:00:00+05:30`);
    return d.toLocaleDateString('en-IN', long
        ? { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }
        : { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
}

export function greeting(now = new Date()) {
    const h = Number(now.toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: TZ }));
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
}

export function firstName(name) {
    return String(name || '').trim().split(/\s+/)[0] || '';
}

/** Elapsed time as 0:12:45 / 1:02:09. */
export function clock(fromIso, now = Date.now()) {
    const s = Math.max(0, Math.floor((now - new Date(fromIso).getTime()) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function metres(m) {
    if (!Number.isFinite(m)) return '';
    return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

/** The current India-time HH:MM, for the "I left at" field. */
export function nowHHMM() {
    return new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
}

/** An address as the stop list shows it: all of it (street, landmark, area, PIN), less a trailing country. */
export function shortAddress(a) {
    return String(a || '').replace(/,?\s*India\s*$/i, '').replace(/\s+/g, ' ').trim();
}
