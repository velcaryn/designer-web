'use client';
/** Small pieces shared by the Field Board, Planner and Reports. */
import { formatMinutes, outcomeLabel } from '@/lib/cloud/field/constants';

const TZ = 'Asia/Kolkata';

export function timeIST(at) {
    if (!at) return '';
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ });
}
export function dayIST(dayKey) {
    if (!dayKey) return '';
    return new Date(`${dayKey}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
}
/** "15 Dec, 9:58 pm" in IST: a moment that may be on another day. */
export function dayAndTime(at) {
    if (!at) return '';
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: TZ })}, ${timeIST(d)}`;
}
export function todayIST() {
    return new Date().toLocaleDateString('en-CA', { timeZone: TZ });
}
export function addDaysKey(dayKey, n) {
    const d = new Date(`${dayKey}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

export function Meter({ done = 0, total = 0, label }) {
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    return (
        <div className="vfo-meter" role="meter" aria-valuemin={0} aria-valuemax={total || 1} aria-valuenow={done} aria-label={label || `${done} of ${total} visits done`}>
            <span className="vfo-meter__track"><span className="vfo-meter__fill" style={{ width: `${pct}%` }} /></span>
            <span>{done}/{total}</span>
        </div>
    );
}

export function Kpi({ label, value, note }) {
    return (
        <div className="vfo-kpi">
            <span className="vfo-kpi__label">{label}</span>
            <span className="vfo-kpi__value">{value}</span>
            {note && <span className="vfo-kpi__note">{note}</span>}
        </div>
    );
}

/** A rep's state on the board, as an icon and words. */
export function RepState({ state }) {
    const s = state || {};
    switch (s.kind) {
        case 'at': return <span className="vfo-state vfo-state--at">📍 At {s.place} since {timeIST(s.since)}{s.offsite ? ' ⚠' : ''}</span>;
        case 'travelling': return <span className="vfo-state vfo-state--moving">🚗 On the way to {s.place}</span>;
        case 'idle': return <span className="vfo-state vfo-state--moving">☕ All stops visited</span>;
        case 'ended': return <span className="vfo-state vfo-state--ended">🌇 Day ended {timeIST(s.since)}</span>;
        case 'not_started': return <span className="vfo-state vfo-state--warn">⏳ Not started</span>;
        default: return <span className="vfo-state">🗒 No plan today</span>;
    }
}

export function visitFlags(v) {
    const f = [];
    if (v.checkIn?.offsite) f.push(`Checked in ${Math.round((v.checkIn.distanceM || 0) / 100) / 10} km from the pin${v.checkIn.offsiteReason ? `: ${v.checkIn.offsiteReason}` : ', no reason given yet'}`);
    if (v.checkIn?.noFix) f.push(`No location at check-in: ${v.checkIn.noFixReason}`);
    if (v.checkIn?.fixPending) f.push(v.status === 'in_progress' ? 'Check-in location still on its way from the phone' : 'The phone never sent the check-in location');
    if (v.checkOut?.fixPending) f.push('The phone has not sent the check-out location');
    if (v.checkOut?.manual) f.push('Check-out time typed in');
    if (v.checkOut?.auto) f.push('Closed automatically at end of day');
    for (const w of v.warnings || []) f.push(`${w.event === 'check_out' ? 'At check-out' : 'At check-in'}: ${w.text}`);
    return f;
}

export function legText(leg) {
    if (!leg || !Number.isFinite(leg.minutes)) return '';
    return `${formatMinutes(leg.minutes)}${Number.isFinite(leg.km) ? ` · ${leg.km.toFixed(1)} km` : ''} ${leg.from === 'day_start' ? 'from day start' : 'from last stop'}`;
}

/** How each outcome reads on the board: an icon and words always, a tone for the badge. */
export const OUTCOME_META = {
    order: { icon: '🧾', tone: 'success' },
    follow_up: { icon: '📅', tone: 'info' },
    info: { icon: '💬', tone: 'neutral' },
    not_met: { icon: '🚪', tone: 'warning' },
    not_interested: { icon: '✋', tone: 'danger' },
};

/** The visit's state as one badge: an outcome once done, otherwise where it stands. */
export function VisitBadge({ v }) {
    if (v.status === 'completed' && v.outcome) {
        const m = OUTCOME_META[v.outcome] || { icon: '•', tone: 'neutral' };
        return <span className={`vfo-badge vfo-badge--${m.tone}`}><span aria-hidden="true">{m.icon}</span> {outcomeLabel(v.outcome)}</span>;
    }
    if (v.status === 'in_progress') return <span className="vfo-badge vfo-badge--active"><span aria-hidden="true">📍</span> There now</span>;
    if (v.status === 'skipped') return <span className="vfo-badge vfo-badge--neutral"><span aria-hidden="true">⏭</span> Skipped</span>;
    return <span className="vfo-badge vfo-badge--plain"><span aria-hidden="true">🗒</span> Not visited yet</span>;
}

/** A person met, in one line: "Thamgam, Purchase · 77085 05686". */
export function contactLine(c) {
    const who = [c.name, c.designation].filter(Boolean).join(', ');
    return [who || 'Name not taken', c.phone].filter(Boolean).join(' · ');
}

/**
 * What the rep did not record on a finished visit, in the office's words.
 * Nothing is required on the phone, so the board says plainly what is missing
 * rather than leaving a blank the eye skips over.
 */
export function reportGaps(v) {
    if (v.status !== 'completed') return [];
    const gaps = [];
    const named = (v.contacts || []).some(c => c.name);
    if (!named && v.outcome !== 'not_met') gaps.push((v.contacts || []).length ? 'Person met has no name' : 'No person met recorded');
    if (!String(v.notes || '').trim()) gaps.push('No notes');
    if (v.outcome === 'follow_up' && !v.nextFollowUp) gaps.push('Follow-up has no date');
    return gaps;
}

/**
 * The day's visits in the order they happened: visited ones by check-in
 * time, then the one in progress, then skipped, then those not reached, in
 * plan order. A travel leg is measured from the stop actually before it, so
 * only this order lets each leg sit under the stop it came from.
 */
export function visitedOrder(visits) {
    const at = (v) => (v.checkIn?.at ? new Date(v.checkIn.at).getTime() : Infinity);
    const rank = (v) => (v.checkIn?.at ? 0 : v.status === 'skipped' ? 1 : 2);
    return [...visits].sort((a, b) => rank(a) - rank(b) || at(a) - at(b) || (a.seq || 0) - (b.seq || 0));
}

/** "28 min · 2.5 km from day start", or "… from Sneka Mind Care Center". */
export function legFrom(leg, visitsById) {
    if (!leg || !Number.isFinite(leg.minutes)) return '';
    const from = leg.from === 'day_start' ? 'day start' : (visitsById.get(String(leg.fromVisitId))?.place?.name || 'the stop before');
    return `${formatMinutes(leg.minutes)}${Number.isFinite(leg.km) ? ` · ${leg.km.toFixed(1)} km` : ''} from ${from}`;
}

/** A follow-up's due date, in words and a tone. */
export function dueText(state, due) {
    switch (state?.kind) {
        case 'overdue': return { text: `Overdue ${state.days} day${state.days === 1 ? '' : 's'} (${dayIST(due)})`, tone: 'danger' };
        case 'today': return { text: 'Due today', tone: 'warning' };
        case 'soon': return { text: `Due ${dayIST(due)}`, tone: 'info' };
        case 'later': return { text: `Due ${dayIST(due)}`, tone: 'neutral' };
        default: return { text: 'No date set', tone: 'warning' };
    }
}
