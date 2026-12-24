/**
 * Field sales: the arithmetic of a day. Pure, shared by the routes, the
 * board, the reports and scripts/check-field.mjs, so every screen counts a
 * minute and a kilometre the same way.
 *
 * Definitions, once:
 *   - On site: check-in to check-out at a place.
 *   - Travel to a place: from the previous event (the previous visit's
 *     check-out, or Start day for the first visit) to this check-in, in
 *     minutes, and the straight-line distance between those two fixes.
 *   - A visit counts as done when it is checked out; skipped visits are
 *     planned but not done.
 */
import { haversineM } from './geo.js';

/** A tap queued offline counts at its device time only when it really waited. */
const QUEUED_AFTER_MS = 60 * 1000;
/** Older than this, a device time is not believed: the phone's clock or the queue is wrong. */
const DEVICE_TIME_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * The time an event is recorded at.
 *
 * Normally the server's clock. A check-in tapped in a hospital basement with
 * no signal reaches the server minutes later from the phone's retry queue; it
 * then counts at the phone's time, bounded so it can never be in the future,
 * older than 12 hours, or earlier than the event before it.
 *
 * Returns { at: Date, source: 'server' | 'device' }.
 */
export function eventTime(deviceAtRaw, serverNow = new Date(), notBefore = null) {
    const server = serverNow instanceof Date ? serverNow : new Date(serverNow);
    const device = deviceAtRaw ? new Date(deviceAtRaw) : null;
    if (!device || Number.isNaN(device.getTime())) return { at: server, source: 'server' };
    const lag = server.getTime() - device.getTime();
    if (lag < QUEUED_AFTER_MS || lag > DEVICE_TIME_MAX_AGE_MS) return { at: server, source: 'server' };
    const floor = notBefore ? new Date(notBefore).getTime() : -Infinity;
    return { at: new Date(Math.max(device.getTime(), floor)), source: 'device' };
}

/** Whole minutes from a to b, never negative. */
export function minutesBetween(a, b) {
    if (!a || !b) return null;
    const ms = new Date(b).getTime() - new Date(a).getTime();
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.round(ms / 60000));
}

const km2 = (m) => (m === null || m === undefined ? null : Math.round(m / 10) / 100);

/**
 * The leg into a check-in from the event before it.
 * prev: { at, fix, kind: 'day_start' | 'visit', visitId? } or null.
 */
export function travelLeg(prev, checkInAt, checkInFix) {
    if (!prev || !prev.at) return null;
    const meters = haversineM(prev.fix, checkInFix);
    return {
        from: prev.kind || 'visit',
        fromVisitId: prev.visitId || null,
        minutes: minutesBetween(prev.at, checkInAt),
        km: km2(meters),
    };
}

/**
 * The event a new check-in travels from: the latest check-out among the
 * day's visits, else the day's start. Visits are the rep's visits that day.
 * `before` limits it to events up to that time: the location of a check-in
 * arrives a few seconds after the check-in itself, and by then a later
 * check-out must not be taken for the leg's start.
 */
export function previousEvent(day, visits, excludeVisitId = null, before = null) {
    let best = null;
    const limit = before ? new Date(before).getTime() : Infinity;
    for (const v of visits || []) {
        if (excludeVisitId && String(v._id) === String(excludeVisitId)) continue;
        const out = v.checkOut?.at;
        if (out && new Date(out).getTime() <= limit && (!best || new Date(out) > new Date(best.at))) {
            best = { at: out, fix: v.checkOut.fix || null, kind: 'visit', visitId: String(v._id) };
        }
    }
    if (best) return best;
    if (day?.start?.at && new Date(day.start.at).getTime() <= limit) return { at: day.start.at, fix: day.start.fix || null, kind: 'day_start' };
    return null;
}

const sum = (xs) => xs.reduce((s, x) => s + (Number(x) || 0), 0);
const avg = (xs) => (xs.length ? Math.round(sum(xs) / xs.length) : null);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Orders a visit raised: quotes and invoices, by count and value (invoices pending approval included). */
function visitOrders(v) {
    const docs = Array.isArray(v.documents) ? v.documents : [];
    return { count: docs.length, value: round2(sum(docs.map(d => d.grandTotal))) };
}

/**
 * One rep's day, summed. `now` closes an open day or visit for the running
 * totals the phone and the board show.
 */
export function daySummary(day, visits, now = new Date()) {
    const vs = visits || [];
    const done = vs.filter(v => v.status === 'completed');
    const onSite = done.map(v => v.onSiteMin).filter(n => Number.isFinite(n));
    const legs = vs.map(v => v.checkIn?.travel).filter(Boolean);
    const travelMin = sum(legs.map(l => l.minutes));
    const km = round2(sum(legs.map(l => l.km)));
    const orders = vs.map(visitOrders);
    const checkIns = vs.map(v => v.checkIn?.at).filter(Boolean).map(d => new Date(d)).sort((a, b) => a - b);
    const checkOuts = vs.map(v => v.checkOut?.at).filter(Boolean).map(d => new Date(d)).sort((a, b) => a - b);
    const inProgress = vs.find(v => v.status === 'in_progress') || null;
    const startAt = day?.start?.at || null;
    const endAt = day?.end?.at || null;
    return {
        planned: vs.filter(v => v.planned !== false).length,
        unplanned: vs.filter(v => v.planned === false).length,
        total: vs.length,
        done: done.length,
        skipped: vs.filter(v => v.status === 'skipped').length,
        pending: vs.filter(v => v.status === 'planned').length,
        inProgressId: inProgress ? String(inProgress._id) : null,
        onSiteMin: sum(onSite) + (inProgress?.checkIn?.at ? minutesBetween(inProgress.checkIn.at, now) : 0),
        avgOnSiteMin: avg(onSite),
        travelMin,
        km,
        offsite: vs.filter(v => v.checkIn?.offsite).length,
        ordersCount: sum(orders.map(o => o.count)),
        ordersValue: round2(sum(orders.map(o => o.value))),
        firstCheckIn: checkIns[0] || null,
        lastCheckOut: checkOuts[checkOuts.length - 1] || null,
        startAt,
        endAt,
        workedMin: startAt ? minutesBetween(startAt, endAt || now) : null,
        // What the rep gave on ending the day (readTravelled), beside the
        // straight-line km measured above. Never mixed: one is typed, one is not.
        enteredKm: Number.isFinite(day?.travelled?.km) ? day.travelled.km : null,
        enteredNote: day?.travelled?.note || '',
    };
}

/**
 * When a day that was never ended stops counting: its last minute, or now if
 * that is sooner. Closing today at 23:59 counted a visit still in progress as
 * on site until midnight (8:52 am to 11:59 pm read as 15 h 08 min on site).
 */
export function openDayClose(dayKey, now = new Date()) {
    const last = new Date(`${dayKey}T23:59:59+05:30`);
    return now < last ? now : last;
}

/**
 * Reports over a range: per rep totals and averages, a row per rep per day,
 * and place coverage. Visits and days are already scoped to the tenant and
 * range by the caller.
 */
export function fieldReport({ visits, days, employees, now = new Date() }) {
    const byRep = new Map();
    const repOf = (id) => {
        if (!byRep.has(id)) byRep.set(id, { employeeId: id, visits: [], days: [] });
        return byRep.get(id);
    };
    for (const v of visits || []) repOf(String(v.employeeId)).visits.push(v);
    for (const d of days || []) repOf(String(d.employeeId)).days.push(d);

    const names = Object.fromEntries((employees || []).map(e => [String(e._id), e.name]));
    const reps = [];
    for (const r of byRep.values()) {
        const vs = r.visits;
        const done = vs.filter(v => v.status === 'completed');
        const planned = vs.filter(v => v.planned !== false);
        const plannedDone = planned.filter(v => v.status === 'completed');
        const onSite = done.map(v => v.onSiteMin).filter(Number.isFinite);
        const legs = vs.map(v => v.checkIn?.travel).filter(Boolean);
        const legMins = legs.map(l => l.minutes).filter(Number.isFinite);
        const legKm = legs.map(l => l.km).filter(Number.isFinite);
        const dayKeys = [...new Set([...vs.map(v => v.date), ...r.days.map(d => d.date)])].sort();
        const perDay = dayKeys.map(key => {
            const dv = vs.filter(v => v.date === key);
            const dd = r.days.find(d => d.date === key) || null;
            return { date: key, ...daySummary(dd, dv, dd?.end?.at ? new Date(dd.end.at) : openDayClose(key, now)) };
        });
        const orders = vs.map(visitOrders);
        const entered = perDay.map(d => d.enteredKm).filter(Number.isFinite);
        reps.push({
            employeeId: r.employeeId,
            name: names[r.employeeId] || vs[0]?.employeeName || 'Unknown',
            daysWorked: r.days.filter(d => d.start?.at).length,
            planned: planned.length,
            unplanned: vs.length - planned.length,
            done: done.length,
            skipped: vs.filter(v => v.status === 'skipped').length,
            completionPct: planned.length ? Math.round((plannedDone.length / planned.length) * 100) : null,
            onSiteMin: sum(onSite),
            avgOnSiteMin: avg(onSite),
            travelMin: sum(legMins),
            avgTravelMin: avg(legMins),
            km: round2(sum(legKm)),
            avgLegKm: legKm.length ? round2(sum(legKm) / legKm.length) : null,
            enteredKm: entered.length ? round2(sum(entered)) : null,
            enteredDays: entered.length,
            visitsPerDay: r.days.length ? round2(done.length / Math.max(1, r.days.filter(d => d.start?.at).length)) : null,
            offsite: vs.filter(v => v.checkIn?.offsite).length,
            ordersCount: sum(orders.map(o => o.count)),
            ordersValue: round2(sum(orders.map(o => o.value))),
            perDay,
        });
    }
    reps.sort((a, b) => a.name.localeCompare(b.name));

    const places = new Map();
    for (const v of visits || []) {
        const key = String(v.clientId || v.place?.name || '');
        if (!key) continue;
        if (!places.has(key)) places.set(key, { clientId: v.clientId || null, name: v.place?.name || '', type: v.place?.type || '', area: v.place?.area || '', visits: 0, minutes: [], lastVisit: null });
        const p = places.get(key);
        if (v.status === 'completed') {
            p.visits += 1;
            if (Number.isFinite(v.onSiteMin)) p.minutes.push(v.onSiteMin);
            if (!p.lastVisit || v.date > p.lastVisit) p.lastVisit = v.date;
        }
    }
    const coverage = [...places.values()]
        .map(p => ({ clientId: p.clientId, name: p.name, type: p.type, area: p.area, visits: p.visits, avgOnSiteMin: avg(p.minutes), lastVisit: p.lastVisit }))
        .sort((a, b) => b.visits - a.visits || a.name.localeCompare(b.name));

    return { reps, coverage };
}

/**
 * The run of most recent working days on which every planned visit was done.
 * A day he did not work (no Start day, no visits) neither breaks nor extends
 * it; a working day with a planned visit missed ends it.
 */
export function fullDayStreak(perDay, today = null) {
    let streak = 0;
    for (const d of [...perDay].sort((a, b) => (a.date < b.date ? 1 : -1))) {
        // Today counts once it is over; until then it can only extend the run, never end it.
        if (today && d.date === today && !d.endAt) {
            if (d.planned > 0 && d.done >= d.planned) streak += 1;
            continue;
        }
        if (!d.startAt && !d.done) continue;
        if (d.planned > 0 && d.done >= d.planned) streak += 1;
        else if (d.planned > 0) break;
    }
    return streak;
}
