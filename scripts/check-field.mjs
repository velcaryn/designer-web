#!/usr/bin/env node
/**
 * check:field - the field sales app's arithmetic and its fence.
 *
 *  1. Distances, the geofence, the business day in India time, device-time
 *     clamping, travel legs, a day's totals and the streak, against values
 *     worked out by hand. The km a rep gives on ending the day: a number or
 *     words, kept apart from the measured km, and never a reason to refuse.
 *  2. The fence: a 'field' session reaches the field API and the session
 *     route and nothing else; a 'field' user holds no module right. Sign-in:
 *     a stray space or tab at the end of a pasted password still signs in,
 *     and a wrong username takes as long as a wrong password.
 *  3. Every rep route goes through getFieldUser(), every office route
 *     through permissionDenied(user, 'field').
 *  4. What a rep can be sent: no cost price from the catalog, no bank
 *     details from places. What a phone can set on a document: a selling
 *     price it typed, checked and recorded beside the list price, and never
 *     an MRP, a tax rate or a discount. An open quote is a quote only.
 *     4c and 4d: styles that set a colour on a bare element, and dashboard
 *     styles that would lose to the app reset. 4e: a span sized inline is
 *     declared a box, or its size is ignored.
 *  5. The headers that let /cloud/field read the GPS and install to a home
 *     screen, declared after the site-wide ones so they win.
 *  1b. Devices and location warnings: what a request says about the device,
 *     and what a fix gives away (a computer, a jump, a repeat, on the pin,
 *     leaving from far away). 4a: the warnings never reach the phone.
 *  8. The office's board: when a follow-up is due and when it is answered,
 *     an open day counted to now (not midnight), the office's note kept from
 *     the phone and its PATCH unable to touch the rep's record.
 *  10. A server that cannot check a session is no signal, not a sign-out.
 *  6. Google Maps links: what a long link says, which hosts count, and that a
 *     short link is followed only to Google's Maps hosts (a fake fetch proves
 *     it without a network).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { haversineM, offsiteCheck, canPinFrom, sanitizeFix, istDayKey, istTime, isDayKey, addDays, dayKeysBetween, monthKeys, directionsLink, GEOFENCE_M, locationWarnings, fixesOfVisits, JUMP_KMH, APPROX_PIN_SOURCE, APPROX_FENCE_M, isApproxPin } from '../lib/cloud/field/geo.js';
import { judgeFix } from '../lib/cloud/field/checkIn.js';
import { describeDevice, sanitizeDeviceId } from '../lib/cloud/field/device.js';
import { eventTime, minutesBetween, travelLeg, previousEvent, daySummary, fieldReport, fullDayStreak, openDayClose } from '../lib/cloud/field/metrics.js';
import { dueState, openFollowUpsFrom } from '../lib/cloud/field/followupRules.js';
import { historyMatch, historyRow, searchWords } from '../lib/cloud/field/historyRules.js';
import { searchCatalog, brandsOf } from '../components/field/catalogSearch.js';
import { sanitizeContacts, formatMinutes, formatDistance, readTravelled, formatEnteredKm, enteredLine, MAX_DAY_KM, missingQuotePrices, unpricedQuoteMessage, repPrice, MAX_REP_PRICE, guessPlaceType, mergeLinkedPlace, sanitizeNewPlace, placeLocationFields, isSamePlace } from '../lib/cloud/field/constants.js';
import { firstUrl, mapsLinkKind, parseMapsUrl, sanitizePin, sanitizeMapsUrl, guessArea, textBesideUrl } from '../lib/cloud/field/mapsLink.js';
import { resolveMapsLink } from '../lib/cloud/field/mapsResolve.js';
import { fieldSessionMayCall, fieldSessionCurrent } from '../lib/cloud/field/fence.js';
import { passwordTries, DUMMY_PASSWORD_HASH } from '../lib/cloud/signInPassword.js';
import bcrypt from 'bcryptjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const read = (p) => readFileSync(join(root, p), 'utf8');
/** A selector list split at its top-level commas (":where(a, b)" stays whole). */
function splitSelectors(list) {
    const out = [];
    let depth = 0, cur = '';
    for (const ch of String(list)) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

// ── 1. Arithmetic ───────────────────────────────────────────────────────────
{
    // One degree of latitude on the mean Earth radius: 111.195 km.
    check(near(haversineM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 111195, 5), 'haversine: one degree of latitude is not 111.195 km');
    // London to Paris, great circle: about 343.5 km.
    check(near(haversineM({ lat: 51.5074, lng: -0.1278 }, { lat: 48.8566, lng: 2.3522 }) / 1000, 343.5, 1.5), 'haversine: London to Paris is not about 343.5 km');
    check(haversineM({ lat: 8.7139, lng: 77.7567 }, { lat: 8.7139, lng: 77.7567 }) === 0, 'haversine: a point is not 0 m from itself');
    check(haversineM(null, { lat: 1, lng: 1 }) === null, 'haversine: a missing fix must give null, not 0');

    // The geofence: distance less the GPS error (capped at 500 m) against 300 m.
    const pin = { lat: 8.7139, lng: 77.7567 };
    const north = (m) => ({ lat: pin.lat + m / 111195, lng: pin.lng });
    check(GEOFENCE_M === 300, 'the geofence is not 300 m');
    check(!offsiteCheck({ ...north(40), accuracy: 15 }, pin).offsite, 'geofence: 40 m from the pin is flagged');
    check(!offsiteCheck({ ...north(350), accuracy: 100 }, pin).offsite, 'geofence: 350 m with 100 m accuracy is flagged (250 m after the error)');
    check(offsiteCheck({ ...north(500), accuracy: 50 }, pin).offsite, 'geofence: 500 m with 50 m accuracy is not flagged');
    check(offsiteCheck({ ...north(900), accuracy: 5000 }, pin).offsite, 'geofence: a vague fix excuses any distance (the credit must be capped)');
    check(near(offsiteCheck({ ...north(2000), accuracy: 10 }, pin).distanceM, 2000, 2), 'geofence: distance reported wrongly');
    check(offsiteCheck({ ...north(5000), accuracy: 10 }, null).offsite === false, 'geofence: a place with no pin cannot be off site');

    // A pin read off a public map (OpenStreetMap, MapmyIndia) is held loosely:
    // a 1 km fence, the first good check-in within it replaces it, Directions
    // go by name and address, and landing on it or leaving far from it says
    // nothing. A pin someone stood at, or a pasted Maps link, keeps 300 m.
    const approx = { ...pin, source: APPROX_PIN_SOURCE };
    check(APPROX_FENCE_M === 1000 && isApproxPin(approx) && isApproxPin({ ...pin, approx: true }) && !isApproxPin({ ...pin, source: 'maps_link' }) && !isApproxPin(null), 'public-map pin: not recognised, or a real pin taken for one');
    check(!offsiteCheck({ ...north(600), accuracy: 20 }, approx).offsite && offsiteCheck({ ...north(1600), accuracy: 20 }, approx).offsite, 'public-map pin: the fence is not 1 km');
    check(offsiteCheck({ ...north(600), accuracy: 20 }, approx, GEOFENCE_M).offsite, 'public-map pin: an explicit 300 m fence (the Map\'s "You\'re at") is ignored');
    const judge = (fix, p) => judgeFix({ fix, pin: p, day: null, visits: [], visit: { _id: 'v1', place: { name: 'X' } }, at: new Date('2026-12-22T05:00:00Z') });
    check(judge({ ...north(250), accuracy: 20 }, approx).canPin, 'public-map pin: a good check-in nearby does not replace it');
    check(!judge({ ...north(1600), accuracy: 20 }, approx).canPin, 'public-map pin: a check-in 1.6 km away replaces it');
    check(!judge({ ...north(250), accuracy: 400 }, approx).canPin, 'public-map pin: a vague fix replaces it');
    check(!judge({ ...north(100), accuracy: 20 }, { ...pin, source: 'first_check_in' }).canPin, 'pinning: a pin someone stood at is replaced by a later check-in');
    check(judge({ ...north(100), accuracy: 20 }, null).canPin, 'pinning: a place with no pin is not pinned by a good first check-in');
    check(!locationWarnings({ kind: 'check_in', at: new Date(), fix: { ...pin, accuracy: 10 }, pin: approx }).some(w => w.code === 'on_pin'), 'public-map pin: landing on it is reported as a location set by hand');
    check(directionsLink({ name: 'CSI Hospital', address: 'Samathanapuram Rd, Palayamkottai', geo: approx }).includes('destination=CSI%20Hospital'), 'public-map pin: Directions go to the guessed coordinates, not the place by name');
    check(directionsLink({ name: 'X', geo: { ...pin, source: 'first_check_in' } }).endsWith(`destination=${pin.lat},${pin.lng}`), 'directions: a pin someone stood at is not used');
    const pinWrite = read('lib/cloud/field/checkIn.js');
    check(/'geo\.source': APPROX_PIN_SOURCE/.test(pinWrite), 'checkIn.js: pinPlace no longer lets a check-in replace a public-map pin');
    check(canPinFrom({ lat: 1, lng: 1, accuracy: 40 }) && !canPinFrom({ lat: 1, lng: 1, accuracy: 400 }), 'pinning: accuracy threshold wrong');
    check(sanitizeFix({ lat: 0, lng: 0, accuracy: 5 }) === null, 'a 0,0 fix (no fix) is accepted');
    check(sanitizeFix({ lat: 95, lng: 10 }) === null, 'an impossible latitude is accepted');
    check(sanitizeFix({ lat: '8.71391234', lng: '77.75671234', accuracy: '12.6' })?.accuracy === 13, 'a fix is not rounded');

    // The business day is India's, whatever the server's clock zone.
    check(istDayKey(new Date('2026-12-14T18:29:00Z')) === '2026-12-14', 'IST day: 23:59 IST lands on the next day');
    check(istDayKey(new Date('2026-12-14T18:31:00Z')) === '2026-12-15', 'IST day: 00:01 IST lands on the day before');
    check(istTime(new Date('2026-12-15T03:42:00Z')) === '09:12', 'IST time: 03:42 UTC is not 09:12');
    check(isDayKey('2026-02-28') && !isDayKey('2026-02-30') && !isDayKey('15-12-2026'), 'day keys: validation wrong');
    check(addDays('2026-12-31', 1) === '2027-01-01' && addDays('2026-03-01', -1) === '2026-02-28', 'day keys: addDays wrong');
    check(dayKeysBetween('2026-12-30', '2027-01-02').length === 4, 'day keys: range wrong');
    check(monthKeys('2026-02')?.to === '2026-02-28' && monthKeys('2026-13') === null, 'month keys wrong');

    // A tap's time: the server's, unless the tap was queued (sent a minute
    // or more late, at most 12 hours), and never before the previous event.
    const server = new Date('2026-12-15T06:00:00Z');
    check(eventTime(new Date(server - 30e3).toISOString(), server).source === 'server', 'device time: a prompt tap must take server time');
    const queued = eventTime(new Date(server - 10 * 60e3).toISOString(), server);
    check(queued.source === 'device' && +queued.at === +server - 10 * 60e3, 'device time: a queued tap must keep its own time');
    check(eventTime(new Date(server - 13 * 3600e3).toISOString(), server).source === 'server', 'device time: a 13-hour-old tap is believed');
    check(eventTime(new Date(server - 5 * 60e3).toISOString(), server, new Date(server - 2 * 60e3)).at.getTime() === server - 2 * 60e3, 'device time: not clamped to the previous event');
    check(eventTime('not a date', server).source === 'server', 'device time: garbage accepted');
    check(eventTime(new Date(+server + 3600e3).toISOString(), server).source === 'server', 'device time: a future tap is believed');

    // Travel and time on site.
    check(minutesBetween('2026-12-15T04:30:00Z', '2026-12-15T05:08:00Z') === 38, 'minutes: 38 not computed');
    check(minutesBetween('2026-12-15T05:08:00Z', '2026-12-15T04:30:00Z') === 0, 'minutes: negative not floored');
    const leg = travelLeg({ at: '2026-12-15T05:08:00Z', fix: pin, kind: 'visit', visitId: 'a' }, new Date('2026-12-15T05:26:00Z'), north(3000));
    check(leg.minutes === 18 && near(leg.km, 3, 0.01) && leg.from === 'visit', 'travel leg wrong');
    check(travelLeg(null, new Date(), pin) === null, 'travel leg from nothing should be null');
    check(travelLeg({ at: '2026-12-15T05:00:00Z', fix: null, kind: 'day_start' }, new Date('2026-12-15T05:20:00Z'), pin).km === null, 'travel leg with no fix must not invent a distance');

    // A day, worked out by hand.
    const at = (hhmm) => new Date(`2026-12-15T${hhmm}:00+05:30`);
    const day = { start: { at: at('09:00'), fix: pin }, end: { at: at('18:00') } };
    const visits = [
        { _id: 'v1', planned: true, status: 'completed', checkIn: { at: at('09:30'), fix: pin, travel: { minutes: 30, km: 0 } }, checkOut: { at: at('10:08'), fix: pin }, onSiteMin: 38, documents: [{ grandTotal: 1000 }] },
        { _id: 'v2', planned: true, status: 'completed', checkIn: { at: at('10:30'), fix: north(3000), offsite: true, travel: { minutes: 22, km: 3 } }, checkOut: { at: at('11:00') }, onSiteMin: 30, documents: [] },
        { _id: 'v3', planned: true, status: 'skipped', documents: [] },
        { _id: 'v4', planned: false, status: 'completed', checkIn: { at: at('12:00'), travel: { minutes: 60, km: 1.5 } }, checkOut: { at: at('12:20') }, onSiteMin: 20, documents: [{ grandTotal: 250.5 }] },
    ];
    const s = daySummary(day, visits, at('19:00'));
    check(s.planned === 3 && s.unplanned === 1 && s.total === 4, 'day: counts wrong');
    check(s.done === 3 && s.skipped === 1 && s.pending === 0, 'day: done or skipped wrong');
    check(s.onSiteMin === 88 && s.avgOnSiteMin === 29, `day: on site ${s.onSiteMin}/${s.avgOnSiteMin}, expected 88/29`);
    check(s.travelMin === 112 && s.km === 4.5, `day: travel ${s.travelMin}/${s.km}, expected 112/4.5`);
    check(s.ordersCount === 2 && s.ordersValue === 1250.5, 'day: orders wrong');
    check(s.offsite === 1 && s.workedMin === 540, 'day: off-site count or hours worked wrong');
    const prev = previousEvent(day, visits, 'v4');
    check(prev?.visitId === 'v2' && prev.kind === 'visit', 'previous event: not the latest check-out');
    check(previousEvent(day, [], null)?.kind === 'day_start', 'previous event: the day start is not used');

    // Reports and the streak.
    const rep = fieldReport({ visits: visits.map(v => ({ ...v, employeeId: 'e1', date: '2026-12-15' })), days: [{ ...day, employeeId: 'e1', date: '2026-12-15' }], employees: [{ _id: 'e1', name: 'Rep' }] });
    check(rep.reps.length === 1 && rep.reps[0].done === 3 && rep.reps[0].completionPct === 67, 'report: completion is not done-of-planned (2 of 3 = 67%)');
    check(rep.reps[0].avgOnSiteMin === 29 && rep.reps[0].avgTravelMin === 37, 'report: averages wrong');
    const perDay = [
        { date: '2026-12-11', startAt: 1, planned: 4, done: 4 },
        { date: '2026-12-12', startAt: 1, planned: 5, done: 5 },
        { date: '2026-12-13', startAt: null, planned: 0, done: 0 },
        { date: '2026-12-14', startAt: 1, planned: 6, done: 6, endAt: 1 },
        { date: '2026-12-10', startAt: 1, planned: 6, done: 4 },
    ];
    check(fullDayStreak(perDay, '2026-12-15') === 3, 'streak: a day off must neither break nor extend it (expected 3)');
    check(fullDayStreak([...perDay, { date: '2026-12-15', startAt: 1, planned: 6, done: 2 }], '2026-12-15') === 3, 'streak: an unfinished today must not break it');

    check(sanitizeContacts([{ name: '  Dr. Ravi  ', phone: '98-765 43210x' }, { designation: 'nobody' }]).length === 1, 'contacts: an empty contact is kept');
    // The km given on ending the day: a number, and words too.
    const tr = (km, note) => JSON.stringify(readTravelled(km, note));
    const is = (km, note = '') => JSON.stringify({ km, note });
    check([['25', 25], [25, 25], [' 25 km ', 25], ['12.55 Kms.', 12.6], ['12,5', 12.5], ['.5', 0.5], ['0', 0], ['1,000', MAX_DAY_KM]].every(([typed, km]) => tr(typed) === is(km)), 'km entered: a plain number is not read as one, or is left in the note');
    check(tr('about 20 to 25 km') === is(20, 'about 20 to 25 km') && tr('25', ' bus,  then bike ') === is(25, 'bus, then bike') && tr('', 'office bike') === is(null, 'office bike') && tr('by bus') === is(null, 'by bus'), 'km entered: words are refused or lost');
    check([['', ''], [null, undefined], ['  ', ' '], ['.', '']].every(([a, b]) => tr(a, b) === 'null'), 'km entered: nothing typed counts as an entry');
    check(tr('5000') === is(null, '5000') && readTravelled('9'.repeat(400)).note.length <= 100, 'km entered: a typing slip is believed, or a long one is stored whole');
    check(formatEnteredKm(25) === '25 km' && formatEnteredKm(0) === '0 km' && formatEnteredKm(null) === '' && formatEnteredKm(undefined) === '', 'km entered: shown wrongly');
    check(enteredLine({ enteredKm: 25, enteredNote: 'bus' }, 'Asha K') === '25 km, entered by Asha: “bus”' && enteredLine({ enteredKm: 0, enteredNote: '' }, 'Asha K') === '0 km, entered by Asha' && enteredLine({ enteredKm: null, enteredNote: 'by bus' }, 'Asha K') === 'Km not given. Note from Asha: “by bus”' && enteredLine({ enteredKm: null, enteredNote: '' }, 'Asha K') === '' && enteredLine(undefined, undefined) === '', 'km entered: the office line is wrong');
    const gave = (date, travelled) => ({ employeeId: 'e1', date, start: { at: `${date}T03:30:00Z` }, end: { at: `${date}T12:30:00Z` }, ...(travelled ? { travelled } : {}) });
    check(daySummary(gave('2026-12-15', { km: 25, note: 'bus' }), []).enteredKm === 25 && daySummary(gave('2026-12-15', { km: 25, note: 'bus' }), []).km === 0 && daySummary(gave('2026-12-15'), []).enteredKm === null && daySummary(null, []).enteredNote === '', 'km entered: lost from the day, or mixed with the measured km');
    const gaveRep = fieldReport({ visits: [], days: [gave('2026-12-14', { km: 12.5, note: '' }), gave('2026-12-15', { km: 0, note: '' }), gave('2026-12-16', { km: null, note: 'by bus' }), gave('2026-12-17')], employees: [] }).reps[0];
    check(gaveRep.enteredKm === 12.5 && gaveRep.enteredDays === 2, `km entered: the report adds ${gaveRep.enteredKm} over ${gaveRep.enteredDays} days, expected 12.5 over 2`);
    const endRoute = read('app/api/cloud/field/day/end/route.js');
    check(/readTravelled\(body\.km, body\.kmNote\)/.test(endRoute) && !/if \(!given\)[^\n]*status: 4/.test(endRoute), 'End day: the km is stored unread, or a day is refused for want of it (a tap kept on the phone would be lost)');
    check(/readTravelled\(km, note\)/.test(read('components/field/EndDaySheet.js')) && /day\/end', body: \{ fix: loc\.fix \|\| null, \.\.\.travelled \}/.test(read('app/(erp)/cloud/field/page.js')), 'End day: the phone does not ask for the km, or does not send it');
    check(formatMinutes(65) === '1 h 05 min' && formatMinutes(38) === '38 min' && formatDistance(0.4) === '400 m' && formatDistance(3.25) === '3.3 km', 'formatting wrong');

    // A quote reaches the customer at once, so it needs a price on every line;
    // an invoice waits for the office, which prices it.
    check(JSON.stringify(missingQuotePrices('Quote', [{ name: 'A', price: 0 }, { name: 'B', price: 12.5 }, { name: 'C' }])) === '["A","C"]', 'quote prices: an item with no price is not caught');
    check(missingQuotePrices('Invoice', [{ name: 'A', price: 0 }]).length === 0, 'quote prices: an invoice, which the office prices, is refused');
    check(/^Enter a selling price for A\. /.test(unpricedQuoteMessage(['A'])) && /^Enter a selling price for A, B and 1 more\. /.test(unpricedQuoteMessage(['A', 'B', 'C'])), 'quote prices: the message names the items wrongly');

    // A selling price the rep typed: blank means the list price; anything
    // typed must be a real amount, or the route refuses it rather than
    // quietly using the list price.
    const given = (v) => repPrice(v).given, value = (v) => repPrice(v).value;
    check([null, undefined, '', '   '].every(v => !given(v)), 'rep price: an empty box is read as a typed price');
    check(value('₹ 1,250.50') === 1250.5 && value(12.3456) === 12.35 && value('0.5') === 0.5, 'rep price: an amount is not read or rounded to the paisa');
    check([0, '0', -5, '-5', 'abc', '12abc', true, {}, Infinity, MAX_REP_PRICE + 1].every(v => given(v) && value(v) === null), 'rep price: zero, a negative, a non-number or an absurd amount is accepted');
    check(value(MAX_REP_PRICE) === MAX_REP_PRICE, 'rep price: the largest allowed amount is refused');

    // A place's type from its name, and a form filled from a Maps link.
    check(guessPlaceType('Kauvery Hospital Tirunelveli') === 'hospital' && guessPlaceType('Shifa Nursing Home') === 'hospital', 'place type: a hospital name is not read as a hospital');
    check(guessPlaceType('Aarthi Scans & Diagnostics') === 'clinic' && guessPlaceType('Sri Ram Polyclinic') === 'clinic', 'place type: a clinic name is not read as a clinic');
    check(guessPlaceType('Sri Ram Medicals') === 'pharmacy' && guessPlaceType('Apollo Pharmacy') === 'pharmacy', 'place type: a pharmacy name is not read as a pharmacy');
    check(guessPlaceType('Dr. Ravi') === 'doctor' && guessPlaceType('Dr Ravi') === 'doctor' && guessPlaceType('Murugan Stores') === null && guessPlaceType('Hospitality Suites') === null, 'place type: a doctor, or a name that says nothing, is read wrongly');
    const linked = { name: 'Kauvery Hospital Tirunelveli', address: 'N Bypass Rd, Vannarpettai, Tirunelveli', area: 'Vannarpettai' };
    const blank = { name: '', address: '', area: '', placeType: 'clinic', phone: '0462' };
    const m1 = mergeLinkedPlace(blank, linked);
    check(m1.name === linked.name && m1.address === linked.address && m1.area === 'Vannarpettai' && m1.placeType === 'hospital' && m1.phone === '0462', 'maps link: an empty form is not filled from the link (or the phone typed is lost)');
    check(mergeLinkedPlace({ ...blank, name: 'kauvery' }, linked).name === linked.name, 'maps link: part of the name typed is not completed from the link');
    // A place typed in twice is one customer; two branches in different areas are two.
    check(isSamePlace({ name: 'Sri ram' }, { name: 'Sri Ram' }) && isSamePlace({ name: 'Sri. Ram ' }, { name: 'sri ram', area: 'Junction' }) && isSamePlace({ name: 'Dr Ravi', area: 'KTC Nagar' }, { name: 'Dr. Ravi', area: 'ktc nagar' }), 'same place: a name typed again with other case, spacing or dots is a new customer');
    check(!isSamePlace({ name: 'Apollo Pharmacy', area: 'Palayamkottai' }, { name: 'Apollo Pharmacy', area: 'Junction' }) && !isSamePlace({ name: 'Sri Ram Hospital' }, { name: 'Sri Ram' }) && !isSamePlace({ name: '' }, { name: '' }) && !isSamePlace({ name: '...' }, { name: '-' }), 'same place: different places are taken for one');
    check(isSamePlace({ name: 'ஸ்ரீ ராம் மருத்துவமனை' }, { name: 'ஸ்ரீ  ராம் மருத்துவமனை' }), 'same place: a name in Tamil is not compared');
    const kept = mergeLinkedPlace({ ...blank, name: 'City Clinic', address: 'Door 5, Main Rd', area: 'Junction' }, linked);
    check(kept.name === 'City Clinic' && kept.address === 'Door 5, Main Rd' && kept.area === 'Junction' && kept.placeType === 'clinic', 'maps link: what the rep typed is overwritten by the link');
}

// ── 1b. Devices and location warnings ───────────────────────────────────────
{
    const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    const cases = [
        [{ 'user-agent': ANDROID_UA, 'sec-ch-ua-platform': '"Android"', 'sec-ch-ua-mobile': '?1', 'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131"' }, 'Android · Chrome', false],
        [{ 'user-agent': ANDROID_UA }, 'Android · Chrome', false],
        [{ 'user-agent': 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36' }, 'Android · Samsung Internet', false],
        [{ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' }, 'iOS · Safari', false],
        [{ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'sec-ch-ua-platform': '"Windows"', 'sec-ch-ua-mobile': '?0' }, 'Windows · Chrome', true],
        [{ 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15' }, 'macOS · Safari', true],
        [{ 'user-agent': 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }, 'Chrome OS · Chrome', true],
    ];
    for (const [h, label, computer] of cases) {
        const d = describeDevice(h);
        check(d.label === label && d.computer === computer, `describeDevice: expected ${label}${computer ? ', a computer' : ''}, got ${d.label}${d.computer ? ', a computer' : ''}`);
    }
    check(describeDevice(new Headers({ 'user-agent': ANDROID_UA })).label === 'Android · Chrome', 'describeDevice: a Headers object is not read');
    check(describeDevice({}).label === 'Unknown device' && !describeDevice({}).computer, 'describeDevice: no headers is not an unknown, non-computer device');

    const at = (hhmm) => new Date(`2026-12-15T${hhmm}:00+05:30`);
    const pin = { lat: 8.7139, lng: 77.7567 };
    const near = { lat: 8.71426, lng: 77.7567, accuracy: 15 }; // 40 m north of the pin
    const codes = (ws) => ws.map(w => w.code).sort().join(',');
    const phone = describeDevice({ 'user-agent': ANDROID_UA });
    // An honest check-in: nothing.
    check(codes(locationWarnings({ kind: 'check_in', at: at('10:30'), fix: near, prev: { at: at('10:00'), fix: { lat: 8.7364, lng: 77.7567, accuracy: 20 } }, pin, device: phone })) === '', 'locationWarnings: an honest check-in 2.5 km and 30 minutes on is warned about');
    // 30 km in 5 minutes.
    const far = { lat: 8.9837, lng: 77.7567, accuracy: 20 };
    const jump = locationWarnings({ kind: 'check_in', at: at('10:05'), fix: near, prev: { at: at('10:00'), fix: far }, pin, device: phone });
    check(codes(jump) === 'jump' && / km\/h\)$/.test(jump[0].text), `locationWarnings: 30 km in 5 minutes is not a jump (${JSON.stringify(jump)})`);
    const kmh = Math.round(((haversineM(far, near) - 35) / 1000) / (5 / 60));
    check(jump[0]?.text.includes(`(${kmh} km/h)`) && kmh > JUMP_KMH, `locationWarnings: the jump's speed is not distance less both accuracies over time (${kmh})`);
    // The same 30 km in the same minute: a jump with no finite speed.
    check(/in under a minute/.test(locationWarnings({ kind: 'check_in', at: at('10:00'), fix: near, prev: { at: at('10:00'), fix: far }, pin })[0]?.text || ''), 'locationWarnings: a jump in no time at all is not reported');
    // 1.9 km in a minute is GPS noise plus a short hop, under JUMP_MIN_M after the accuracies.
    check(codes(locationWarnings({ kind: 'check_in', at: at('10:01'), fix: near, prev: { at: at('10:00'), fix: { lat: 8.7313, lng: 77.7567, accuracy: 15 } }, pin })) === '', 'locationWarnings: a 1.9 km hop is called a jump');
    // A computer.
    check(codes(locationWarnings({ kind: 'day_start', at: at('09:00'), fix: near, device: describeDevice({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36' }) })) === 'computer', 'locationWarnings: a day started from Windows is not warned about');
    check(codes(locationWarnings({ kind: 'check_in', at: at('09:00'), fix: null, device: describeDevice({ 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15' }) })) === 'computer', 'locationWarnings: a computer without a fix is not warned about');
    // The exact coordinates given at another place; the same place may repeat (two visits to one hospital).
    const visits = [{ _id: 'v1', clientId: 'c1', place: { name: 'Hospital 1' }, checkIn: { at: at('10:00'), fix: { lat: 8.72, lng: 77.74, accuracy: 10 } } }, { _id: 'v2', clientId: 'c2', place: { name: 'Clinic 1' } }];
    const others = fixesOfVisits(visits, 'v2');
    check(others.length === 1 && others[0].placeKey === 'c1' && others[0].name === 'Hospital 1', `fixesOfVisits: ${JSON.stringify(others)}`);
    check(codes(locationWarnings({ kind: 'check_in', at: at('11:00'), fix: { lat: 8.72, lng: 77.74, accuracy: 10 }, others, placeKey: 'c2' })) === 'repeat', 'locationWarnings: the exact location of another place is not warned about');
    check(codes(locationWarnings({ kind: 'check_in', at: at('11:00'), fix: { lat: 8.72, lng: 77.74, accuracy: 10 }, others, placeKey: 'c1' })) === '', 'locationWarnings: a second visit to the same place is warned about for repeating its location');
    check(codes(locationWarnings({ kind: 'check_in', at: at('11:00'), fix: { lat: 8.720001, lng: 77.74, accuracy: 10 }, others, placeKey: 'c2' })) === '', 'locationWarnings: a location 10 cm away is called a repeat');
    // On the pin to the metre; 40 m off is a phone.
    check(codes(locationWarnings({ kind: 'check_in', at: at('11:00'), fix: { ...pin, accuracy: 5 }, pin })) === 'on_pin', "locationWarnings: a fix exactly on the place's pin is not warned about");
    check(codes(locationWarnings({ kind: 'check_in', at: at('11:00'), fix: near, pin })) === '', 'locationWarnings: a fix 40 m from the pin is called on the pin');
    // Leaving from far away, unless the time was typed in (the rep is somewhere else by then).
    const away = { lat: 8.7229, lng: 77.7567, accuracy: 20 }; // 1 km north
    check(codes(locationWarnings({ kind: 'check_out', at: at('11:00'), fix: away, prev: { at: at('10:30'), fix: near }, pin })) === 'left_far', 'locationWarnings: a check-out 1 km from the place is not warned about');
    check(codes(locationWarnings({ kind: 'check_out', at: at('11:00'), fix: away, prev: { at: at('10:30'), fix: near }, pin, manual: true })) === '', 'locationWarnings: a typed-in check-out is warned about for being away from the place');
    check(codes(locationWarnings({ kind: 'check_in', at: at('11:00'), fix: away, pin })) === '', 'locationWarnings: left_far applies to a check-in (the geofence already flags those)');
}

// ── 2. The fence ────────────────────────────────────────────────────────────
{
    for (const p of ['/api/cloud/field/today', '/api/cloud/field/visits/abc/check-in', '/api/cloud/auth']) check(fieldSessionMayCall(p), `fence: a rep cannot reach ${p}`);
    for (const p of ['/api/cloud/items', '/api/cloud/documents', '/api/cloud/erp/home', '/api/cloud/theme', '/api/cloud/erp/field/board', '/api/cloud/fieldx', '/api/cloud/auth/x', '/api/cloud/field', '', null, undefined]) {
        check(!fieldSessionMayCall(p), `fence: a rep can reach ${String(p)}`);
    }
    const auth = read('lib/cloudAuth.js');
    check(/payload\.role === 'field' && !fieldSessionMayCall\(requestPath\(req\)\)\) return null;/.test(auth), 'lib/cloudAuth.js: getCloudUser no longer fences field sessions');
    // One phone at a time: only the latest sign-in's session id is good, and a token without one is refused.
    check(fieldSessionCurrent({ sid: 'b' }, { fieldSession: { id: 'b' } }), 'one phone: the latest sign-in is refused');
    for (const [payload, account, what] of [[{ sid: 'a' }, { fieldSession: { id: 'b' } }, 'an older sign-in'], [{}, { fieldSession: { id: 'b' } }, 'a token with no session id'], [{ sid: '' }, { fieldSession: { id: '' } }, 'an empty session id'], [{ sid: 'a' }, {}, 'an account with no sign-in on record'], [{ sid: 'a' }, null, 'no account']]) {
        check(!fieldSessionCurrent(payload, account), `one phone: ${what} is accepted`);
    }
    check(/if \(payload\.role === 'field' && !fieldSessionCurrent\(payload, account\)\) return null;/.test(auth) && /projection: \{[^}]*'fieldSession\.id': 1/.test(auth), 'lib/cloudAuth.js: getCloudUser does not refuse a field session older than the latest sign-in');
    const login = read('app/api/cloud/auth/route.js');
    check(/if \(role === 'field'\) \{\s*sid = randomUUID\(\);/.test(login) && /\$set: \{ fieldSession: \{ id: sid,/.test(login) && /\.\.\.\(sid \? \{ sid \} : \{\}\)/.test(login), 'app/api/cloud/auth/route.js: a field sign-in does not take a new session id into the account and the token');
    check(sanitizeDeviceId('0123456789abcdef0123456789abcdef') === '0123456789abcdef0123456789abcdef' && sanitizeDeviceId('x') === '' && sanitizeDeviceId('a b c d e f g h') === '' && sanitizeDeviceId({}) === '', 'one phone: sanitizeDeviceId lets through something that is not a plain id');

    // Sign-in: what was typed first, then without a stray space or tab at the end; nothing else is changed.
    const tries = (p) => JSON.stringify(passwordTries(p));
    for (const [typed, want, what] of [
        ['Pass@0101\t', ['Pass@0101\t', 'Pass@0101'], 'a tab at the end is not dropped on the second try'],
        ['Pass@0101  ', ['Pass@0101  ', 'Pass@0101'], 'spaces at the end are not dropped on the second try'],
        ['Pass@0101', ['Pass@0101'], 'a clean password is tried twice'],
        [' Pass@0101', [' Pass@0101'], 'a space at the start is dropped (only the end is forgiven)'],
        ['Pass 0101', ['Pass 0101'], 'a space inside a password is touched'],
        ['   ', ['   '], 'a password of only spaces is tried as an empty one'],
    ]) check(tries(typed) === JSON.stringify(want), `sign-in: ${what}`);
    check(/for \(const attempt of passwordTries\(password\)\)/.test(login) && /bcrypt\.compare\(attempt, user\?\.passwordHash \|\| DUMMY_PASSWORD_HASH\)/.test(login), 'app/api/cloud/auth/route.js: sign-in does not try passwordTries(), against the dummy hash when the username is unknown');
    // A malformed dummy hash is answered at once, so a wrong username would answer faster than a wrong password.
    const dummyStart = Date.now();
    const dummyMatched = await bcrypt.compare('anything', DUMMY_PASSWORD_HASH).catch(() => 'threw');
    const dummyMs = Date.now() - dummyStart;
    check(dummyMatched === false && dummyMs >= 40 && /^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(DUMMY_PASSWORD_HASH), `sign-in: the dummy hash is not a well-formed cost-12 bcrypt hash (answered ${dummyMatched} in ${dummyMs} ms), so an unknown username is told apart by its speed`);
    const perms = read('lib/permissions.js');
    check(/if \(role === 'field'\) return false;/.test(perms), "lib/permissions.js: hasPermission no longer refuses every module to role 'field'");
    check(/\{ key: 'field', label: 'Field Sales' \}/.test(perms), 'lib/permissions.js: the Field Sales module is missing');
    check(/export function isAdminRole/.test(perms), 'lib/permissions.js: isAdminRole is missing');
    // A rep must arrive on /cloud/field with a full page load, or the login page's Permissions-Policy (no GPS) stays in force.
    for (const f of ['app/(erp)/cloud/login/page.js', 'app/(erp)/cloud/dashboard/layout.js']) {
        const src = read(f);
        check(/role === 'field'\)[^\n]*window\.location\.(replace|assign)\('\/cloud\/field'\)/.test(src) || /role === 'field'\) \{[^}]*window\.location\.(replace|assign)\('\/cloud\/field'\)/.test(src), `${f}: a field rep is not sent to /cloud/field with a full page load`);
    }
}

// ── 3. Every route is gated ─────────────────────────────────────────────────
function routes(dir) {
    const out = [];
    const walk = (d) => {
        for (const name of readdirSync(d)) {
            const p = join(d, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (name === 'route.js') out.push(p);
        }
    };
    walk(join(root, dir));
    return out;
}
const handlers = (src) => (src.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g) || []).length;
{
    const rep = routes('app/api/cloud/field');
    check(rep.length >= 15, `expected the rep API under app/api/cloud/field, found ${rep.length} routes`);
    for (const f of rep) {
        const src = readFileSync(f, 'utf8');
        const gated = (src.match(/await getFieldUser\(req\)/g) || []).length;
        check(gated >= handlers(src) && handlers(src) > 0, `${relative(root, f)}: a handler does not call getFieldUser()`);
        check(!/getCloudUser\(/.test(src), `${relative(root, f)}: a rep route must use getFieldUser(), not getCloudUser()`);
    }
    const office = routes('app/api/cloud/erp/field');
    check(office.length >= 8, `expected the office API under app/api/cloud/erp/field, found ${office.length} routes`);
    for (const f of office) {
        const src = readFileSync(f, 'utf8');
        const direct = (src.match(/permissionDenied\(user, 'field'\)/g) || []).length;
        const viaGate = /async function gate\([^)]*\)\s*\{[\s\S]*?permissionDenied\(user, 'field'\)[\s\S]*?\n\}/.test(src) ? (src.match(/await gate\(req\)/g) || []).length : 0;
        check(direct + viaGate >= handlers(src) && handlers(src) > 0, `${relative(root, f)}: a handler is not gated by permissionDenied(user, 'field')`);
    }
}

// ── 4. What a rep can be sent ───────────────────────────────────────────────
{
    const catalog = read('app/api/cloud/field/catalog/route.js');
    check(!/projection:[^}]*costPrice/.test(catalog) && !/costPrice:\s*[a-z]/i.test(catalog), 'field catalog: costPrice is read or sent');
    const places = read('app/api/cloud/field/places/route.js');
    check(!/bankDetails/.test(places.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), 'field places: bank details are read or sent');
    check(/projection:/.test(places), 'field places: the client read has no projection');
    const docs = read('app/api/cloud/field/documents/route.js');
    check(!/\bl\.(unitPrice|listPrice|rate|mrp|taxRate|tax|gst\w*|discount\w*|freeQty)\b/.test(docs), 'field documents: an MRP, tax, discount or list price is taken from the phone');
    // The one price a phone may send is the selling price it typed, and only through repPrice().
    check((docs.match(/\bl\.price\b/g) || []).length === 1 && /const typed = repPrice\(l\.price\);/.test(docs), 'field documents: a typed price is read without repPrice()');
    check(/typed\.given && typed\.value === null\) return NextResponse\.json\([^\n]*status: 400/.test(docs), 'field documents: a typed price that is not a real amount is not refused');
    check(/const listPrice = perLineUnit\(item, item\.defaultUnitPrice, unit\);/.test(docs) && /const unitPrice = typed\.given \? typed\.value : listPrice;/.test(docs), 'field documents: an empty price box does not fall back to the catalog price');
    check(/repPrices\.push\(\{[^}]*listPrice[^}]*price: unitPrice/.test(docs) && /\.\.\.\(repPrices\.length \? \{ repPrices \} : \{\}\)/.test(docs), 'field documents: a price the rep set is not recorded beside the list price for the office');
    // An open quote is a quote with no customer, asked for in so many words. An invoice always has one.
    check(/const openQuote = docType === 'Quote' && !body\.clientId && body\.openQuote === true;/.test(docs), 'field documents: an open quote is allowed for something other than a quote, or without being asked for');
    check(/if \(!openQuote && !client\) return NextResponse\.json\(/.test(docs), 'field documents: a document other than an open quote can be made with no customer');
    // A place typed in again must not become a second customer, on the phone or in the planner.
    for (const f of ['app/api/cloud/field/visits/route.js', 'app/api/cloud/erp/field/places/route.js']) {
        const src = read(f);
        const lookup = src.indexOf('await findSamePlace(db, '), insert = src.indexOf("collection('tenant_clients').insertOne(");
        check(lookup > -1 && insert > lookup, `${f}: a new place is saved without looking for the customer it already is (findSamePlace)`);
    }
    check(/createDocument\(db, \{/.test(docs), 'field documents: not created through lib/cloud/invoice/create.js');
    check(/missingQuotePrices\(docType, [^\n]*\n[^\n]*status: 400[\s\S]*createDocument\(db, \{/.test(docs), 'field documents: a quote with an unpriced item is not refused before it is created');
    check(/status: docType === 'Invoice' \? 'draft' : 'sent'/.test(docs), 'field documents: an invoice from the field is not held as a draft for approval');
}

// ── 4a. The office's evidence stays with the office ─────────────────────────
{
    // Warnings are stored on the visit, outside checkIn and checkOut, so the
    // phone's view of a visit cannot carry them; only officeVisit adds them.
    const server = read('lib/cloud/field/server.js');
    const pv = server.slice(server.indexOf('export function publicVisit'), server.indexOf('export function officeVisit')).replace(/\/\*[\s\S]*?\*\//g, '');
    check(pv.length > 100 && !/warnings/.test(pv), 'lib/cloud/field/server.js: publicVisit sends the location warnings to the phone');
    for (const f of routes('app/api/cloud/field')) {
        const src = readFileSync(f, 'utf8');
        check(!/officeVisit|\bday\.warnings\b|warnings: (day|visit|v)\./.test(src), `${relative(root, f)}: a rep route sends the office's location warnings`);
    }
    for (const f of ['app/api/cloud/erp/field/board/route.js', 'app/api/cloud/erp/field/visits/[id]/route.js', 'app/api/cloud/erp/field/reports/route.js']) {
        check(/\.map\(officeVisit\)|officeVisit\(/.test(read(f)) && !/publicVisit/.test(read(f)), `${f}: the office's view of a visit is not officeVisit (the warnings are missing)`);
    }
}

// ── 4b. The phone's GPS ─────────────────────────────────────────────────────
{
    // A cached position can belong to the last place: every tap asks afresh.
    const loc = read('components/field/location.js');
    const opts = loc.match(/getCurrentPosition\([\s\S]*?\{([^{}]*maximumAge[^{}]*)\}\s*,?\s*\)/);
    check(!!opts && /maximumAge:\s*0\b/.test(opts[1]), 'components/field/location.js: getFix may return a cached position (maximumAge must be 0)');
}

// ── 4c. Scoped element rules ────────────────────────────────────────────────
{
    // `.vbf a { color }` is (0,1,1) and beats every one-class rule, so a Link
    // styled .vbf-btn--primary came out dark on purple. A colour set on a bare
    // element under the app's scope must go through :where(), which keeps it at
    // one class so the component classes after it still win.
    for (const [file, scope] of [['components/field/field.css', '\\.vbf'], ['components/cloud-app/field/fieldOffice.css', '\\.vc-app\\s+\\.vfo']]) {
        const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
        for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (!/(^|[;\s])color\s*:/.test(body)) continue;
            for (const one of splitSelectors(sel)) {
                if (new RegExp(`^${scope}\\s+(a|p|span|li|button|h[1-6])\\b`).test(one)) {
                    check(false, `${file}: "${one}" sets a colour on a bare element and outranks the component classes; wrap the element in :where(...)`);
                }
            }
        }
    }
}

// ── 4d. Dashboard styles outrank the app reset ──────────────────────────────
{
    // components/ui/app-reset.css sets .vc-app button:where(...) { background-
    // color: transparent; color: inherit } at (0,1,1). A one-class rule such as
    // .vfo-btn--primary is (0,1,0) and loses, so the dashboard's buttons came
    // out white until hovered. Every selector in these files starts with
    // .vc-app and then the file's own class: (0,2,0) or more, which wins, and
    // never reaches past the file's own components.
    for (const [file, prefix] of [['components/cloud-app/field/fieldOffice.css', 'vfo'], ['components/cloud-app/notify/bell.css', 'vbell'], ['components/cloud-app/config/fieldAlerts.css', 'vfa']]) {
        const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
        let selectors = 0;
        for (const [, prelude] of css.matchAll(/([^{}]+)\{/g)) {
            if (prelude.trim().startsWith('@')) continue;
            for (const sel of splitSelectors(prelude)) {
                selectors++;
                if (!new RegExp(`^\\.vc-app\\s+\\.${prefix}(?:-[\\w-]+)?(?![\\w-])`).test(sel)) check(false, `${file}: "${sel}" must start with ".vc-app .${prefix}", or components/ui/app-reset.css outranks it (or it styles more than its own components)`);
            }
        }
        check(selectors > 5, `${file}: no rules found, so 4d is not reading it`);
    }
}

// ── 4e. A sized span is a box ───────────────────────────────────────────────
{
    // The board's meter fill is a <span> inside a <span>, sized by an inline
    // width. An inline element ignores width and height, so the bar never
    // filled and every rep read as nothing done, in every theme, until the
    // fill was made a block. A span sized inline must be declared a box.
    const css = ['components/field/field.css', 'components/cloud-app/field/fieldOffice.css']
        .map(f => read(f).replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
    const files = [];
    const walk = (d) => {
        for (const name of readdirSync(d)) {
            const p = join(d, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (name.endsWith('.js')) files.push(p);
        }
    };
    for (const d of ['components/field', 'components/cloud-app/field', 'app/(erp)/cloud/field', 'app/(erp)/cloud/dashboard/field']) walk(join(root, d));
    let sized = 0;
    for (const f of files) {
        for (const [, cls] of readFileSync(f, 'utf8').matchAll(/<span\s+className="([\w-]+)[^"]*"\s+style=\{\{\s*(?:width|height)\s*:/g)) {
            sized++;
            const rules = [...css.matchAll(new RegExp(`\\.${cls}(?![\\w-])[^{}]*\\{([^{}]*)\\}`, 'g'))].map(m => m[1]).join(';');
            check(/display\s*:\s*(block|inline-block|flex|inline-flex|grid)\b/.test(rules), `${relative(root, f)}: <span class="${cls}"> is sized inline, but .${cls} is not a block, so the browser ignores the size`);
        }
    }
    check(sized > 0, '4e found no sized spans, so it is not reading the components');
}

// ── 5. Headers ──────────────────────────────────────────────────────────────
{
    const cfg = read('next.config.mjs');
    check(/const FIELD_CSP = ERP_CSP\.replace\("manifest-src 'none'", "manifest-src 'self'"\)/.test(cfg), "next.config.mjs: the field CSP no longer allows the manifest");
    check(/geolocation=\(self\)/.test(cfg) && /camera=\(self\)/.test(cfg), 'next.config.mjs: the field Permissions-Policy no longer allows GPS and camera');
    const siteWide = cfg.indexOf("source: '/:path*'");
    const field = cfg.indexOf("source: '/cloud/field/:path*', headers: FIELD_HEADERS");
    check(field > -1, 'next.config.mjs: /cloud/field/:path* has no field headers');
    check(siteWide === -1 || field > siteWide, 'next.config.mjs: the field headers must come after the site-wide ones, or the site-wide geolocation=() wins');
    check(cfg.indexOf("source: '/cloud/field', headers: FIELD_HEADERS") > -1, 'next.config.mjs: /cloud/field itself has no field headers');

    // 5b. Map tiles. A CSP belongs to the document and both apps move between
    // pages without reloading, so the tile host must be allowed app-wide: a
    // per-page entry only works when the map page is opened by its URL, and
    // the sidebar's link to it got a blank map.
    check(/value: withTiles\(FIELD_CSP\)/.test(cfg), 'next.config.mjs: the field app CSP no longer allows the OpenStreetMap tiles, so the rep\'s Map is blank');
    check(/source: '\/cloud\/dashboard\/:path\*', headers: \[\{ key: 'Content-Security-Policy', value: DASHBOARD_CSP \}\]/.test(cfg), 'next.config.mjs: the dashboard CSP no longer allows the map tiles app-wide');
    check(!/source: '\/cloud\/dashboard\/field\/places/.test(cfg), 'next.config.mjs: a per-page map CSP is back; it fails on client-side navigation');
}

// ── 5c. The Map screen keeps the rep's position on the phone ───────────────
{
    // "You are here" is watched while the Map is open, and the location
    // notice promises it is never sent. Neither file may send anything.
    for (const f of ['components/field/FieldMap.js', 'app/(erp)/cloud/field/map/page.js']) {
        const src = read(f);
        check(!/sendOrQueue|method\s*:|navigator\.sendBeacon|fetch\s*\(/.test(src), `${f}: sends something; the Map screen's position must stay on the phone`);
    }
    const loc = read('components/field/location.js');
    check(/export function watchFix/.test(loc) && /clearWatch/.test(loc), 'location.js: watchFix must return a stop that clears the watch');
    check(/return \(\) => \{ gone = true; stopWatch\.current\?\.\(\)/.test(read('app/(erp)/cloud/field/map/page.js')), 'Map screen: the position watch must stop when the screen closes');
}

// ── 5d. VelBiz Mobile reads, and only reads ────────────────────────────────
{
    // The partners' phone app shows the field team, sales and stock. Every
    // change is made in the dashboard. Its only writes are signing in and out.
    const files = [];
    const walk = (dir) => {
        for (const n of readdirSync(join(root, dir))) {
            const p = `${dir}/${n}`;
            if (statSync(join(root, p)).isDirectory()) walk(p);
            else if (p.endsWith('.js')) files.push(p);
        }
    };
    walk('components/mobile');
    walk('app/(erp)/cloud/mobile');
    check(files.length >= 8, 'VelBiz Mobile: its files are not where this check looks');
    for (const f of files) {
        const src = read(f);
        const writes = (src.match(/method\s*:\s*'(POST|PUT|PATCH|DELETE)'/g) || []).length;
        const allowed = f === 'components/mobile/MobileShell.js' ? 2 : 0; // POST and DELETE /api/cloud/auth
        check(writes <= allowed, `${f}: VelBiz Mobile writes something; it is read-only, changes are made in the dashboard`);
        if (f === 'components/mobile/MobileShell.js') {
            const calls = src.match(/fetch\('([^']+)'/g) || [];
            check(calls.every(c => c.includes('/api/cloud/auth')), 'MobileShell.js: a write to something other than sign-in');
        }
    }
    const cfg = read('next.config.mjs');
    check(/source: '\/cloud\/mobile\/:path\*', headers: \[\{ key: 'Content-Security-Policy', value: MOBILE_CSP \}\]/.test(cfg) && /const MOBILE_CSP = withTiles\(FIELD_CSP\)/.test(cfg), 'next.config.mjs: /cloud/mobile lost its manifest and map tiles');
    const mf = read('app/(erp)/cloud/mobile/manifest.webmanifest/route.js');
    check(/start_url: '\/cloud\/mobile'/.test(mf) && /scope: '\/cloud\/mobile'/.test(mf) && /display: 'standalone'/.test(mf), 'VelBiz Mobile manifest: start, scope or standalone display is wrong');
}

// ── 6. Google Maps links ────────────────────────────────────────────────────
{
    // What a long link says. The pin is !3d!4d (the place), never the @ map
    // centre when both are there; an embed has them the other way round.
    const PLACE = 'https://www.google.com/maps/place/Kauvery+Hospital+Tirunelveli/@8.73,77.72,15z/data=!4m6!3m5!1s0x3b0411:0x9c1f!8m2!3d8.7336179!4d77.7229201!16s%2Fg%2F11c1qz';
    const place = parseMapsUrl(PLACE);
    check(place?.name === 'Kauvery Hospital Tirunelveli' && place.lat === 8.733618 && place.lng === 77.72292, 'maps link: a place link is not read, or the map centre is taken for the pin');
    const embed = parseMapsUrl('https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3943.1!2d77.720439!3d8.733672!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x3b0411%3A0x9c1f!2sKauvery%20Hospital%20Tirunelveli!5e0!3m2!1sen!2sin!4v1');
    check(embed?.name === 'Kauvery Hospital Tirunelveli' && embed.lat === 8.733672 && embed.lng === 77.720439, 'maps link: an embed link is not read (!2d is the longitude, !3d the latitude)');
    const query = parseMapsUrl('https://maps.google.com/?q=Shifa+Hospital,+Trivandrum+Rd,+Palayamkottai,+Tirunelveli,+Tamil+Nadu+627002');
    check(query?.name === 'Shifa Hospital' && query.address === 'Trivandrum Rd, Palayamkottai, Tirunelveli, Tamil Nadu 627002' && query.area === 'Palayamkottai' && query.lat === null, 'maps link: a search link is not split into name, address and area');
    const coords = parseMapsUrl('https://www.google.com/maps?q=8.7139,77.7567');
    check(coords?.lat === 8.7139 && coords.lng === 77.7567 && coords.name === '', 'maps link: a dropped pin (?q=lat,lng) is not read');
    const dms = parseMapsUrl("Here: https://www.google.com/maps/place/8%C2%B043'59.1%22N+77%C2%B043'22.5%22E.");
    check(dms?.lat === 8.733083 && dms.lng === 77.722917 && dms.name === '', "maps link: a pin named 8°43'59.1\"N is not read (or the ' cuts the link short)");
    const dir = parseMapsUrl('https://www.google.com/maps/dir/Current+Location/Kauvery+Hospital,+Tirunelveli/@8.70,77.70,13z');
    check(dir?.name === 'Kauvery Hospital' && dir.lat === null, 'maps link: a directions link pins the middle of the route');
    check(parseMapsUrl('https://www.google.com/maps/search/hospitals/@8.70,77.70,14z')?.lat == null, 'maps link: a search link pins the middle of the results');
    check(parseMapsUrl('https://www.google.com/maps/@8.7139,77.7567,17z')?.lat === 8.7139, 'maps link: a bare map view is not pinned at its centre');
    check(parseMapsUrl('https://www.google.com/maps') === null && parseMapsUrl('https://example.com/maps/place/X') === null && parseMapsUrl('') === null, 'maps link: a link with nothing in it, or not from Google, is read');
    check(guessArea('Trivandrum Rd, Palayamkottai, Tirunelveli, Tamil Nadu 627002') === 'Palayamkottai' && guessArea('Junction, Tirunelveli, Tamil Nadu 627001, India') === 'Junction' && guessArea('Tirunelveli') === '' && guessArea('2/11, Tirunelveli') === '' && guessArea('N Bypass Rd, Vannarpettai') === '' && guessArea('N Bypass Rd, Tirunelveli, Tamil Nadu 627003') === '', 'maps link: the area is guessed wrongly');
    const shared = textBesideUrl('Kauvery Hospital Tirunelveli\nN Bypass Rd, Vannarpettai\nhttps://maps.app.goo.gl/AbC123');
    check(shared.name === 'Kauvery Hospital Tirunelveli' && shared.address === 'N Bypass Rd, Vannarpettai', 'maps link: the name and address shared beside a link are lost');
    check(firstUrl('Kauvery\nhttps://maps.app.goo.gl/AbC123?g_st=iw).') === 'https://maps.app.goo.gl/AbC123?g_st=iw', 'maps link: the link is not cut out of a shared message');

    // Which hosts count. The resolver fetches only what is 'short'.
    const kinds = {
        'https://maps.app.goo.gl/AbC123': 'short', 'https://goo.gl/maps/7pB8QkZy6f4DC5yw8': 'short',
        'https://www.google.com/maps/place/X': 'long', 'https://www.google.co.in/maps?q=X': 'long', 'https://maps.google.com/?q=X': 'long', 'https://google.com/maps/@1,2,3z': 'long',
        'https://goo.gl/AbC123': null, 'https://maps.app.goo.gl.evil.com/x': null, 'https://maps.app.goo.gl@evil.com/x': null, 'https://evil.com/maps.app.goo.gl/x': null,
        'https://maps.app.goo.gl:8443/x': null, 'https://user:pw@maps.app.goo.gl/x': null, 'https://www.google.com/search?q=x': null, 'https://www.google.com/url?q=https://evil.com': null,
        'http://169.254.169.254/latest/meta-data/': null, 'javascript:alert(1)': null, 'file:///etc/passwd': null, '': null,
    };
    for (const [url, want] of Object.entries(kinds)) check(mapsLinkKind(url) === want, `maps link: ${url || '(empty)'} is ${mapsLinkKind(url)}, expected ${want}`);
    check(sanitizeMapsUrl('see https://maps.app.goo.gl/AbC123.') === 'https://maps.app.goo.gl/AbC123' && sanitizeMapsUrl('https://evil.com/x') === '' && sanitizeMapsUrl(`https://www.google.com/maps/place/${'x'.repeat(1000)}`) === '', 'maps link: a stored link is not limited to a Google Maps link of sensible length');
    check(sanitizePin({ lat: '8.7336179', lng: '77.7229201' })?.lat === 8.733618 && sanitizePin({ lat: 0, lng: 0 }) === null && sanitizePin({ lat: 91, lng: 0 }) === null && sanitizePin({ lat: 'x', lng: 1 }) === null && sanitizePin('8,77') === null, 'maps link: a pin is not checked and rounded');
    const fromForm = sanitizeNewPlace({ name: 'X', geo: { lat: 95, lng: 1 }, mapsUrl: 'https://evil.com/maps' });
    check(fromForm.geo === null && fromForm.mapsUrl === '', 'maps link: a new place keeps a bad pin or a link that is not Google Maps');
    const loc = placeLocationFields(sanitizeNewPlace({ name: 'X', geo: { lat: 8.7336, lng: 77.7229 }, mapsUrl: 'https://maps.app.goo.gl/AbC123' }));
    check(loc.geo?.source === 'maps_link' && loc.geo.accuracy === null && loc.mapsUrl === 'https://maps.app.goo.gl/AbC123' && Object.keys(placeLocationFields(sanitizeNewPlace({ name: 'X' }))).length === 0, 'maps link: a new place does not record where its pin came from');
    check(directionsLink({ name: 'X', mapsUrl: 'https://maps.app.goo.gl/AbC123' }) === 'https://maps.app.goo.gl/AbC123', 'directions: a place made from a Maps link does not open that link');
    check(!directionsLink({ name: 'X', mapsUrl: 'https://www.google.com/url?q=https://evil.com' }).includes('evil') && !directionsLink({ name: 'X', mapsUrl: 'javascript:alert(1)' }).includes('javascript'), 'directions: a stored link that is not Google Maps is opened');
    check(directionsLink({ geo: { lat: 8.7, lng: 77.7 }, mapsUrl: 'https://maps.app.goo.gl/AbC123' }).endsWith('destination=8.7,77.7'), 'directions: a pin no longer comes before the link');
}

// ── 6b. The resolver, against a fake Google ─────────────────────────────────
{
    const SHORT = 'https://maps.app.goo.gl/AbC123';
    const LONG = 'https://www.google.com/maps/place/Kauvery+Hospital+Tirunelveli/@8.73,77.72,15z/data=!3m1!4b1!4m6!3m5!1s0x3b0411:0x9c1f!8m2!3d8.7336179!4d77.7229201';
    // answer(url, n) gives { status, location?, body? } for the n-th request.
    const fake = (answer) => {
        const calls = [];
        const fn = async (url, opts) => {
            calls.push({ url, redirect: opts?.redirect });
            const r = answer(url, calls.length);
            return { status: r.status, ok: r.status >= 200 && r.status < 300, headers: { get: (k) => (String(k).toLowerCase() === 'location' ? r.location ?? null : null) }, text: async () => r.body ?? '' };
        };
        fn.calls = calls;
        return fn;
    };
    const onlyShortHosts = (f) => f.calls.every(c => /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//.test(c.url) && c.redirect === 'manual');

    const ok = fake(() => ({ status: 302, location: LONG }));
    const r1 = await resolveMapsLink(`Kauvery\n${SHORT}`, { fetchImpl: ok });
    check(r1?.name === 'Kauvery Hospital Tirunelveli' && r1.lat === 8.733618 && r1.url === LONG && ok.calls.length === 1 && onlyShortHosts(ok), 'resolver: a short link is not followed once, by hand, to the long one');

    const internal = fake(() => ({ status: 302, location: 'http://169.254.169.254/latest/meta-data/' }));
    check(await resolveMapsLink(SHORT, { fetchImpl: internal }) === null && internal.calls.length === 1, 'resolver: a redirect off Google Maps is followed (it must stop, unfetched)');
    const consent = fake(() => ({ status: 302, location: `https://consent.google.com/m?continue=${encodeURIComponent(LONG)}&gl=IN` }));
    const r2 = await resolveMapsLink(SHORT, { fetchImpl: consent });
    check(r2?.lat === 8.733618 && consent.calls.length === 1, 'resolver: a consent page is fetched, or its continue address is not read');
    const consentOut = fake(() => ({ status: 302, location: `https://consent.google.com/m?continue=${encodeURIComponent('https://evil.com/maps/place/X')}` }));
    check(await resolveMapsLink(SHORT, { fetchImpl: consentOut }) === null && consentOut.calls.length === 1, 'resolver: a consent page leading off Google Maps is followed');
    const loop = fake((url, n) => ({ status: 302, location: `https://maps.app.goo.gl/hop${n}` }));
    check(await resolveMapsLink(SHORT, { fetchImpl: loop }) === null && loop.calls.length <= 4 && onlyShortHosts(loop), `resolver: a redirect loop is not cut off (${loop.calls.length} requests)`);
    const page = fake(() => ({ status: 200, body: `<html><a href="${LONG.replace(/&/g, '&amp;')}">Open</a> <a href="https://evil.com/maps/place/Y">x</a></html>` }));
    const r3 = await resolveMapsLink(SHORT, { fetchImpl: page });
    check(r3?.lat === 8.733618 && page.calls.length === 1, 'resolver: a short link that answers with a page is not read from the page');
    const gone = fake(() => ({ status: 404 }));
    check(await resolveMapsLink(SHORT, { fetchImpl: gone }) === null, 'resolver: a dead link gives a place');
    const never = fake(() => ({ status: 302, location: LONG }));
    const r4 = await resolveMapsLink(`${LONG} `, { fetchImpl: never });
    check(r4?.lat === 8.733618 && never.calls.length === 0, 'resolver: a long link is fetched instead of read');
    check(await resolveMapsLink('https://evil.com/x', { fetchImpl: never }) === null && await resolveMapsLink('no link here', { fetchImpl: never }) === null && never.calls.length === 0, 'resolver: a link that is not Google Maps is fetched');
    const huge = fake(() => ({ status: 302, location: `${LONG}!${'1sx'.repeat(400)}` }));
    const r5 = await resolveMapsLink(SHORT, { fetchImpl: huge });
    check(r5?.lat === 8.733618 && r5.url === SHORT, 'resolver: a long link too big to keep is stored instead of the short one');
    const pinOnly = fake(() => ({ status: 302, location: 'https://www.google.com/maps?q=8.7336,77.7229' }));
    const r6 = await resolveMapsLink(`Kauvery Hospital Tirunelveli\nN Bypass Rd, Vannarpettai\n${SHORT}`, { fetchImpl: pinOnly });
    check(r6?.name === 'Kauvery Hospital Tirunelveli' && r6.address === 'N Bypass Rd, Vannarpettai' && r6.area === '' && r6.lat === 8.7336, 'resolver: the name shared beside a link is not used when the link has none');
    let threw = false;
    let offlineCalls = 0;
    try { await resolveMapsLink(SHORT, { fetchImpl: async () => { offlineCalls += 1; throw new Error('offline'); } }); } catch { threw = true; }
    check(threw, 'resolver: a network failure is swallowed inside the resolver (the routes, not it, fail open)');
    check(offlineCalls === 3, `resolver: a connection that keeps dropping is tried ${offlineCalls} times, not 3`);
    // Google drops some connections at once: a later try goes through. A timeout is not tried again.
    let attempts = 0;
    const dropsFirst = async () => {
        attempts += 1;
        if (attempts === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
        return { status: 302, ok: false, headers: { get: (k) => (String(k).toLowerCase() === 'location' ? LONG : null) }, text: async () => '' };
    };
    const r7 = await resolveMapsLink(SHORT, { fetchImpl: dropsFirst }).catch(() => null);
    check(r7?.lat === 8.733618 && attempts === 2, `resolver: a connection Google dropped is not tried again (${attempts} attempt(s))`);
    let timeouts = 0;
    let timedOut = false;
    try {
        await resolveMapsLink(SHORT, { fetchImpl: async () => { timeouts += 1; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } });
    } catch { timedOut = true; }
    check(timedOut && timeouts === 1, `resolver: a timeout is tried again (${timeouts} attempts), doubling the wait`);

    // Both routes: limited per user, and Google failing never fails the form.
    for (const f of ['app/api/cloud/field/places/from-link/route.js', 'app/api/cloud/erp/field/places/from-link/route.js']) {
        const src = read(f);
        check(/await rateLimitBy\(String\([^)]*\.sub\), 'maps-link', LIMITS\.mapsLink\)/.test(src), `${f}: not rate-limited per user`);
        check(/resolveMapsLink\(text\)\.catch\(\(\) => null\)/.test(src), `${f}: a Google failure is not turned into "type the details instead"`);
    }
    check(/mapsLink: \{ max: \d+, windowMs: /.test(read('lib/rateLimit.js')), 'lib/rateLimit.js: LIMITS.mapsLink is missing');
}

// ── 7. The rep is never kept waiting ────────────────────────────────────────
// Check in and check out are two steps: the tap is recorded at once and the
// GPS follows in the background; alerts reach Telegram after the response.
{
    // The leg into a check-in whose location came later starts no later than the check-in.
    const day = { start: { at: '2026-12-16T04:00:00Z', fix: { lat: 8.7, lng: 77.7, accuracy: 10 } } };
    const visits = [
        { _id: 'a', checkOut: { at: '2026-12-16T05:00:00Z', fix: { lat: 8.71, lng: 77.7, accuracy: 10 } } },
        { _id: 'b', checkIn: { at: '2026-12-16T05:20:00Z' } },
        { _id: 'c', checkOut: { at: '2026-12-16T06:00:00Z', fix: { lat: 8.72, lng: 77.7, accuracy: 10 } } },
    ];
    check(previousEvent(day, visits, 'b', '2026-12-16T05:20:00Z')?.visitId === 'a', 'previousEvent: a later check-out was taken as the start of an earlier leg');
    check(previousEvent(day, visits, 'b')?.visitId === 'c', 'previousEvent: without a limit, the latest check-out is the start');
    check(previousEvent(day, [], 'b', '2026-12-16T03:00:00Z') === null, 'previousEvent: a day started after the check-in was taken as its start');

    const ci = read('app/api/cloud/field/visits/[id]/check-in/route.js');
    check(/body\.fixLater === true/.test(ci), 'check-in: the phone cannot check in before the GPS answers (fixLater)');
    check(/fixPending: fixLater/.test(ci), 'check-in: a check-in waiting for its location is not marked fixPending');
    check(/kind: 'visit_checked_in'/.test(ci), 'check-in: the office is not alerted');
    for (const f of ['app/api/cloud/field/visits/[id]/check-in/location/route.js', 'app/api/cloud/field/visits/[id]/check-out/location/route.js']) {
        const src = read(f);
        check(/getFieldUser\(req\)/.test(src) && /ownVisit\(db, ctx, id\)/.test(src), `${f}: not limited to the rep's own visit`);
        check(/fixPending': true/.test(src), `${f}: a location could replace the one the visit was judged on`);
    }
    check(/body\.fixLater === true && !manual/.test(read('app/api/cloud/field/visits/[id]/check-out/route.js')), 'check-out: the phone cannot check out before the GPS answers (fixLater)');

    // Every alert a rep's tap raises goes to Telegram after the response.
    const apiDir = join(root, 'app/api/cloud/field');
    const walk = (d) => readdirSync(d).flatMap(n => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : [f]; });
    for (const f of walk(apiDir).filter(x => x.endsWith('route.js'))) {
        const src = readFileSync(f, 'utf8');
        const calls = src.split('await notify(db, {').length - 1;
        const background = (src.match(/\}, \{ background: true \}\);/g) || []).length;
        check(calls === background, `${relative(root, f)}: ${calls - background} alert(s) make the rep wait on Telegram`);
    }
    const notifySrc = read('lib/cloud/notify/index.js');
    check(/key: 'visit_checked_in'/.test(notifySrc), 'alerts: the check-in alert is not in Config, Alerts');
    check(/after\(fanOut\)/.test(notifySrc), 'alerts: the background send does not use after()');

    // The phone opens from what it kept, and sharing puts the PDF first.
    check(/cachedMe\(\)/.test(read('components/field/FieldShell.js')), 'field app: it waits for the server before showing anything');
    check(/useState\(\(\) => cachedDay\(userId\)\)/.test(read('app/(erp)/cloud/field/page.js')), 'Today: it does not open from the plan kept on the phone');
    check(/clearCache\(\)/.test(read('components/field/FieldShell.js')) && /clearFieldCache\(\)/.test(read('app/(erp)/cloud/login/page.js')), 'field app: a kept plan can outlive its login');
    const shareSrc = read('components/field/ShareButtons.js');
    check(shareSrc.indexOf('Share PDF') > -1 && shareSrc.indexOf('Share PDF') < shareSrc.indexOf('Share link'), 'share: the PDF is not the first choice');
}

// ── 8. The office's board: follow-ups, office notes, an open day ────────────
{
    check(dueState(null, '2026-12-18').kind === 'none', 'dueState: no date is not "none"');
    check(dueState('2026-12-16', '2026-12-18').kind === 'overdue' && dueState('2026-12-16', '2026-12-18').days === 2, 'dueState: two days late is not overdue by 2');
    check(dueState('2026-12-18', '2026-12-18').kind === 'today', 'dueState: today is not today');
    check(dueState('2026-12-21', '2026-12-18').kind === 'soon' && dueState('2026-12-22', '2026-12-18').kind === 'later', 'dueState: soon is within 3 days');

    const fu = (id, client, date, extra = {}) => ({ _id: id, clientId: client, date, status: 'completed', outcome: 'follow_up', place: { name: id }, ...extra });
    const sources = [
        fu('revisited', 'c1', '2026-12-16', { nextFollowUp: '2026-12-17' }),
        fu('planned', 'c2', '2026-12-16', { nextFollowUp: '2026-12-15' }),
        fu('closed', 'c3', '2026-12-16', { followUpClosed: { at: new Date() } }),
        fu('older', 'c4', '2026-12-10'),
        fu('newer', 'c4', '2026-12-16', { nextFollowUp: '2026-12-18' }),
        fu('nodate', 'c5', '2026-12-17'),
    ];
    const others = [
        { _id: 'x1', clientId: 'c1', date: '2026-12-17', status: 'completed' },
        { _id: 'x2', clientId: 'c2', date: '2026-12-19', status: 'planned' },
        { _id: 'x3', clientId: 'c5', date: '2026-12-17', status: 'completed' },
    ];
    const open = openFollowUpsFrom(sources, others, '2026-12-18');
    const ids = open.map(o => o.visitId);
    check(!ids.includes('revisited'), 'follow-ups: a place visited again still shows its follow-up');
    check(!ids.includes('closed'), 'follow-ups: one the office marked done still shows');
    check(ids.includes('planned') && open.find(o => o.visitId === 'planned').planned?.date === '2026-12-19', 'follow-ups: one planned again is dropped or does not say for when');
    check(ids.includes('newer') && !ids.includes('older'), 'follow-ups: the latest visit does not speak for the place');
    check(ids.includes('nodate'), 'follow-ups: a completed visit the same day answered a follow-up made that day');
    check(ids.join() === 'planned,newer,nodate', `follow-ups: not most urgent first (${ids.join()})`);

    const now = new Date('2026-12-18T03:55:00Z'); // 9:25 am IST
    check(openDayClose('2026-12-18', now).getTime() === now.getTime(), 'reports: an open day today counts on past now');
    check(openDayClose('2026-12-17', now).toISOString() === '2026-12-17T18:29:59.000Z', 'reports: an open past day does not close at its last minute');
    const rep = fieldReport({
        visits: [{ _id: 'v', employeeId: 'e', date: '2026-12-18', status: 'in_progress', planned: true, checkIn: { at: '2026-12-18T03:22:00Z' } }],
        days: [{ employeeId: 'e', date: '2026-12-18', start: { at: '2026-12-18T03:03:00Z' } }],
        employees: [{ _id: 'e', name: 'E' }], now,
    });
    check(rep.reps[0].perDay[0].onSiteMin === 33, `reports: a visit in progress today counts to midnight (${rep.reps[0].perDay[0].onSiteMin} min)`);

    // The office's note is the office's: never in what the phone is sent.
    const server = read('lib/cloud/field/server.js');
    const pv = server.slice(server.indexOf('export function publicVisit'), server.indexOf('export function officeVisit')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    check(!/office|followUpClosed/.test(pv), 'publicVisit: the office note or follow-up close reaches the phone');
    const patch = read('app/api/cloud/erp/field/visits/[id]/route.js');
    check(/export async function PATCH/.test(patch) && !/\.\.\.body/.test(patch), 'office PATCH: the body is spread into the visit');
    check(!/\$set: \{[^}]*\b(outcome|notes|contacts)\b/.test(patch), "office PATCH: it rewrites the rep's own record");
    check(/followUpClosed: null/.test(read('app/api/cloud/erp/field/plans/route.js')), 'planner: a follow-up the office marked done is still offered');
    // The board runs in the order things happened, so each leg sits under the stop it came from.
    check(/visitedOrder\(visits\)/.test(read('app/(erp)/cloud/dashboard/field/page.js')), 'board: stops are not shown in the order they were visited');
}

// ── 9. History, editing a finished visit, and the price list ───────────────
{
    // A search finds only this rep's own visits, and what is typed is never a pattern.
    const m = historyMatch({ tenantId: 'T', employeeId: 'E1', q: 'karunya (a+', statuses: ['completed'] });
    check(m.tenantId === 'T' && m.employeeId === 'E1', 'history: the search is scoped to the tenant and the rep');
    check(m.$and.length === 2 && m.$and[1].$or[0]['place.name'].test('x (a+ y') && !m.$and[1].$or[0]['place.name'].test('aaa'), 'history: typed brackets and plus signs are text, not a pattern');
    check(searchWords('  a b c d e f g h ').length === 5, 'history: at most five words are searched');
    check(historyMatch({ tenantId: 'T', employeeId: 1, date: '2026-12-18', statuses: ['completed'] }).date === '2026-12-18' && !('date' in historyMatch({ tenantId: 'T', employeeId: 1, date: '18-12-2026', statuses: ['completed'] })), 'history: a day filter must be a real day key');
    const row = historyRow({ _id: 'v', date: '2026-12-18', status: 'completed', place: { name: 'P', area: 'A', pin: { lat: 1, lng: 2 } }, checkIn: { at: 'x', fix: { lat: 9, lng: 9 } }, warnings: [{ code: 'x' }], notes: 'n', contacts: [{ name: 'Dr', phone: '9' }] });
    check(!JSON.stringify(row).match(/"lat"|"lng"|warnings|fix/), 'history: a row carries no coordinates or warnings');
    const hist = read('app/api/cloud/field/history/route.js');
    check(/getFieldUser\(req\)/.test(hist) && !/officeVisit/.test(hist) && /employeeId/.test(hist), 'history route: rep-only, no office view of a visit');
    const visitRoute = read('app/api/cloud/field/visits/[id]/route.js');
    check(/status === 'in_progress' \|\| visit\.status === 'completed'/.test(visitRoute) && /editedAt/.test(visitRoute), 'visit PATCH: a finished visit can be corrected on any day, and says so (editedAt)');
    check(/OUTCOME_KEYS\.includes\(body\.outcome\)/.test(visitRoute) && /visit\.status !== 'completed'\) set\.outcome = ''/.test(visitRoute), 'visit PATCH: a finished visit never loses its outcome');
    const vp = read('app/(erp)/cloud/field/visit/[id]/page.js');
    check(/Save changes/.test(vp) && /undoChanges/.test(vp) && /if \(data\?\.visit\?\.status === 'completed'\) return true/.test(vp), 'visit screen: a finished visit is saved with a button, not as it is typed');

    // The price list: every word must match; stock first; the brands offered.
    const mk = (name, manufacturer, stock, types = '', section = '') => ({ itemId: name, name, title: name, manufacturer, stock, types, section });
    const cat = [
        mk('Dispovan Needle', 'HMD', 0, '20 to 25 G'), mk('Syringe with Needle, 5 ml', 'MediPlus', 0), mk('Dispovan Syringe with Needle 5ml', 'HMD', 400),
        mk('AV Fistula Needle', 'MediPlus', 0), mk('Spinal Needle', 'Romsons', 0), mk('Scalp Vein Set', 'HMD', 100),
        ...['Single Lumen', 'Double Lumen, Paediatric', 'Double Lumen, Adult', 'Triple Lumen, Paediatric', 'Triple Lumen, Adult', 'Four Lumen, Adult'].map(t => mk(`CVC Kit, ${t}`, 'MediPlus', 0, '', 'Central Venous Access')),
        mk('CVC Drape', 'Micro Barrier', 0),
    ];
    const needle = searchCatalog(cat, 'needle');
    check(['HMD', 'MediPlus', 'Romsons'].every(b => needle.some(i => i.manufacturer === b)), 'price list: "needle" finds the HMD, MediPlus and Romsons needles');
    check(needle[0].stock > 0, 'price list: what is in stock comes first');
    check(searchCatalog(cat, 'cvc kit mediplus').length === 6, 'price list: "cvc kit mediplus" finds all six MediPlus CVC kits');
    check(searchCatalog(cat, 'cvc').length === 7 && searchCatalog(cat, 'cvc', 'MediPlus').length === 6, 'price list: the brand filter narrows a search');
    check(searchCatalog(cat, 'lumen paediatric').length === 2, 'price list: every word must match');
    check(brandsOf(cat)[0].brand === 'MediPlus', 'price list: brands are listed with the most products first');
    const catalogRoute = read('app/api/cloud/field/catalog/route.js');
    check(/title: \(i\.priceListLinked \? i\.name : i\.listName\) \|\| i\.name/.test(catalogRoute), 'catalog: two sizes in stock, priced from one row of the list, must not read the same');
    check(!/costPrice/.test(catalogRoute.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'catalog: the cost price is never read');
}

// ── 10. "Cannot check" is not "signed out" ──────────────────────────────────
{
    // A 401 sends the phone to the sign-in page. When the database does not
    // answer, the session is refused with something else, and the phone keeps
    // the plan and the tap.
    const cloudAuth = read('lib/cloudAuth.js');
    const account = cloudAuth.slice(cloudAuth.indexOf('export async function getCloudUser'), cloudAuth.indexOf('export async function replacedFieldSession'));
    check(/catch \(err\) \{[^}]*throw new SessionUnavailableError\(err\);/.test(account), 'getCloudUser: a database that does not answer reads as signed out');
    const front = read('lib/cloud/field/auth.js');
    check(/instanceof SessionUnavailableError/.test(front) && /code: 'unavailable'/.test(front) && /status: 503/.test(front), "getFieldUser: a session it could not check must answer 503 'unavailable'");
    check(/throw err;/.test(front), 'getFieldUser: any other fault must still reach the route, not pass for no signal');
    check(/offline: res\.status === 503 && data\?\.code === 'unavailable'/.test(read('components/field/api.js')), 'field api: a server that could not check the session must count as no signal');
    // Every route calls it inside its own try, so what it throws becomes a clean answer.
    const walk = (d) => readdirSync(join(root, d)).flatMap(n => { const f = `${d}/${n}`; return statSync(join(root, f)).isDirectory() ? walk(f) : [f]; });
    for (const f of walk('app/api/cloud/field').filter(p => p.endsWith('route.js'))) {
        const src = read(f);
        for (const m of src.matchAll(/await getFieldUser\(/g)) {
            const before = src.slice(src.lastIndexOf('export async function', m.index), m.index);
            check(/try \{/.test(before), `${f}: getFieldUser() is called outside a try`);
        }
    }
}

if (failures.length) {
    console.error(`check:field - ${failures.length} problem(s):`);
    for (const f of failures.slice(0, 40)) console.error(`  - ${f}`);
    process.exit(1);
}
console.log('check:field - clean (distances, geofence, IST day, device time, travel and day totals, streak, fence, route gates, rep payloads and prices, one phone per login, location warnings kept from the phone, open quotes, scoped styles, sized spans, field headers, Maps links and the resolver, sign-in passwords, two-step check-in and check-out, background alerts, kept plan, PDF first, follow-ups, office notes, open-day totals, a server that cannot check a session)');
