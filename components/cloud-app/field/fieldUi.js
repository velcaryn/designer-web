'use client';
/** Small pieces shared by the Field Board, Planner and Reports. */
import { formatMinutes } from '@/lib/cloud/field/constants';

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
