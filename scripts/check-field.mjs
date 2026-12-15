#!/usr/bin/env node
/**
 * check:field - the field sales app's arithmetic and its fence.
 *
 *  1. Distances, the geofence, the business day in India time, device-time
 *     clamping, travel legs, a day's totals and the streak, against values
 *     worked out by hand.
 *  2. The fence: a 'field' session reaches the field API and the session
 *     route and nothing else; a 'field' user holds no module right.
 *  3. Every rep route goes through getFieldUser(), every office route
 *     through permissionDenied(user, 'field').
 *  4. What a rep can be sent: no cost price from the catalog, no bank
 *     details from places, and a phone's prices never reach a document.
 *  5. The headers that let /cloud/field read the GPS and install to a home
 *     screen, declared after the site-wide ones so they win.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { haversineM, offsiteCheck, canPinFrom, sanitizeFix, istDayKey, istTime, isDayKey, addDays, dayKeysBetween, monthKeys, GEOFENCE_M } from '../lib/cloud/field/geo.js';
import { eventTime, minutesBetween, travelLeg, previousEvent, daySummary, fieldReport, fullDayStreak } from '../lib/cloud/field/metrics.js';
import { sanitizeContacts, formatMinutes, formatDistance, missingQuotePrices, unpricedQuoteMessage } from '../lib/cloud/field/constants.js';
import { fieldSessionMayCall } from '../lib/cloud/field/fence.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const read = (p) => readFileSync(join(root, p), 'utf8');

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
    check(formatMinutes(65) === '1 h 05 min' && formatMinutes(38) === '38 min' && formatDistance(0.4) === '400 m' && formatDistance(3.25) === '3.3 km', 'formatting wrong');

    // A quote reaches the customer at once, so it needs a price on every line;
    // an invoice waits for the office, which prices it.
    check(JSON.stringify(missingQuotePrices('Quote', [{ name: 'A', price: 0 }, { name: 'B', price: 12.5 }, { name: 'C' }])) === '["A","C"]', 'quote prices: an item with no price is not caught');
    check(missingQuotePrices('Invoice', [{ name: 'A', price: 0 }]).length === 0, 'quote prices: an invoice, which the office prices, is refused');
    check(/^A has no selling price yet/.test(unpricedQuoteMessage(['A'])) && /^A, B and 1 more have/.test(unpricedQuoteMessage(['A', 'B', 'C'])), 'quote prices: the message names the items wrongly');
}

// ── 2. The fence ────────────────────────────────────────────────────────────
{
    for (const p of ['/api/cloud/field/today', '/api/cloud/field/visits/abc/check-in', '/api/cloud/auth']) check(fieldSessionMayCall(p), `fence: a rep cannot reach ${p}`);
    for (const p of ['/api/cloud/items', '/api/cloud/documents', '/api/cloud/erp/home', '/api/cloud/theme', '/api/cloud/erp/field/board', '/api/cloud/fieldx', '/api/cloud/auth/x', '/api/cloud/field', '', null, undefined]) {
        check(!fieldSessionMayCall(p), `fence: a rep can reach ${String(p)}`);
    }
    const auth = read('lib/cloudAuth.js');
    check(/payload\.role === 'field' && !fieldSessionMayCall\(requestPath\(req\)\)\) return null;/.test(auth), 'lib/cloudAuth.js: getCloudUser no longer fences field sessions');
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
    check(!/\bl\.(unitPrice|price|rate|mrp|taxRate|discountPct)\b/.test(docs), 'field documents: a line price, MRP, tax or discount is taken from the phone');
    check(/unitPrice: perLineUnit\(item, item\.defaultUnitPrice, unit\)/.test(docs), 'field documents: line prices are not built from the catalog');
    check(/createDocument\(db, \{/.test(docs), 'field documents: not created through lib/cloud/invoice/create.js');
    check(/missingQuotePrices\(docType, [^\n]*\n[^\n]*status: 400[\s\S]*createDocument\(db, \{/.test(docs), 'field documents: a quote with an unpriced item is not refused before it is created');
    check(/status: docType === 'Invoice' \? 'draft' : 'sent'/.test(docs), 'field documents: an invoice from the field is not held as a draft for approval');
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
    for (const [file, scope] of [['components/field/field.css', 'vbf'], ['components/cloud-app/field/fieldOffice.css', 'vfo']]) {
        const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
        for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (!/(^|[;\s])color\s*:/.test(body)) continue;
            for (const one of sel.split(',').map(x => x.trim())) {
                if (new RegExp(`^\\.${scope}\\s+(a|p|span|li|button|h[1-6])\\b`).test(one)) {
                    check(false, `${file}: "${one}" sets a colour on a bare element at (0,1,1) and outranks the component classes; write .${scope} :where(...)`);
                }
            }
        }
    }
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
}

if (failures.length) {
    console.error(`check:field - ${failures.length} problem(s):`);
    for (const f of failures.slice(0, 40)) console.error(`  - ${f}`);
    process.exit(1);
}
console.log('check:field - clean (distances, geofence, IST day, device time, travel and day totals, streak, fence, route gates, rep payloads, field headers)');
