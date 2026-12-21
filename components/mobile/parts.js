'use client';
/**
 * Pieces Live and Map share: the day switcher, the rep picker, a stop's
 * status pill, and the one-line "where is the rep" from the board's state.
 */
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { addDays, istDayKey } from '@/lib/cloud/field/geo';
import { dayLabel, timeIST, formatMinutes } from '@/components/field/fmt';
import { useMobile } from './MobileShell';

export function minutesSince(at, now = Date.now()) {
    if (!at) return null;
    return Math.max(0, Math.round((now - new Date(at).getTime()) / 60000));
}

/** Where the rep is, in words, from the board's state (app/api/cloud/erp/field/board). */
export function whereNow(entry, isToday, isFuture = false) {
    const s = entry?.state || {};
    const name = entry?.rep?.name?.split(/\s+/)[0] || 'The rep';
    switch (s.kind) {
        case 'at': return { icon: '📍', title: `At ${s.place}`, sub: `Checked in at ${timeIST(s.since)}${isToday ? `, ${formatMinutes(minutesSince(s.since))} so far` : ''}${s.offsite ? ' · away from the pin' : ''}`, live: true };
        case 'travelling': return { icon: '🛵', title: `On the way to ${s.place}`, sub: `Moving since ${timeIST(s.since)}${isToday ? ` (${formatMinutes(minutesSince(s.since))})` : ''}`, live: true };
        case 'idle': return { icon: '✅', title: 'Every planned visit is done', sub: 'The day has not been ended yet.' };
        case 'ended': return { icon: '🏁', title: 'Day ended', sub: `${name} ended the day at ${timeIST(s.since)}.` };
        case 'not_started': return { icon: isFuture ? '🗓️' : '⏳', title: isFuture ? 'Planned' : isToday ? 'Day not started yet' : 'Day was never started', sub: `${entry?.visits?.length || 0} visits planned${isFuture ? `. ${name} starts the day from the field app.` : '.'}` };
        default: return { icon: '🗓️', title: 'No visits planned', sub: 'Plan the day from the dashboard: Field Sales, Plan.' };
    }
}

export function StatusPill({ v }) {
    if (v.status === 'in_progress') return <span className="vbf-pill vbf-pill--live">● Checked in</span>;
    if (v.status === 'completed') return <span className="vbf-pill vbf-pill--done">✓ Done</span>;
    if (v.status === 'skipped') return <span className="vbf-pill vbf-pill--skipped">Skipped</span>;
    return <span className="vbf-pill vbf-pill--info">To visit</span>;
}

export function DateBar() {
    const { date, setDate, board, reload } = useMobile();
    const today = istDayKey();
    const busy = board.status === 'loading' || board.status === 'refreshing';
    return (
        <div className="vbm-datebar">
            <button type="button" className="vbf-icon-btn vbf-icon-btn--plain" onClick={() => setDate(addDays(date, -1))} aria-label="The day before"><ChevronLeft size={22} aria-hidden="true" /></button>
            <div className="vbm-datebar__label">
                <strong>{date === today ? 'Today' : dayLabel(date)}</strong>
                <span>{date === today ? dayLabel(date, { long: true }) : (date === addDays(today, -1) ? 'Yesterday' : date > today ? 'Planned' : 'Earlier day')}</span>
            </div>
            <button type="button" className="vbf-icon-btn vbf-icon-btn--plain" onClick={() => setDate(addDays(date, 1))} aria-label="The day after"><ChevronRight size={22} aria-hidden="true" /></button>
            {date !== today
                ? <button type="button" className="vbf-btn vbf-btn--sm vbf-btn--ghost" onClick={() => setDate(today)}>Today</button>
                : <button type="button" className={`vbf-icon-btn vbf-icon-btn--plain vbm-refresh${busy ? ' is-busy' : ''}`} onClick={reload} aria-label="Refresh now"><RefreshCw size={19} aria-hidden="true" /></button>}
        </div>
    );
}

/** Which rep's day to show, when there is more than one. */
export function RepPicker({ entries, repId, onPick }) {
    if (!entries || entries.length < 2) return null;
    return (
        <div className="vbm-reps" role="tablist" aria-label="Field rep">
            {entries.map(e => (
                <button key={e.rep.employeeId} type="button" role="tab" aria-selected={e.rep.employeeId === repId}
                    className={`vbf-chip${e.rep.employeeId === repId ? ' is-active' : ''}`} onClick={() => onPick(e.rep.employeeId)}>
                    {e.rep.name} <span className="vbm-reps__n">{e.visits.length}</span>
                </button>
            ))}
        </div>
    );
}

/** The rep to show: the one asked for, else the first with a plan, else the first. */
export function pickEntry(boardData, repId) {
    const list = boardData?.board || [];
    return list.find(e => e.rep.employeeId === repId) || list.find(e => e.visits.length) || list[0] || null;
}
