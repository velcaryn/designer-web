'use client';
/**
 * History: what the rep entered at past visits, found again by date or by
 * hospital, so before going in he can read what he wrote last time. Search
 * matches the hospital, the area, the notes and the people met. Opening a
 * visit shows it in full, and a finished visit can be corrected there.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Search, X } from 'lucide-react';
import { api } from '@/components/field/api';
import { dayLabel, timeIST, formatMinutes, placeTypeOf, outcomeLabel } from '@/components/field/fmt';

const OUTCOME_ICONS = { order: '🧾', follow_up: '📅', info: '💬', not_met: '🚪', not_interested: '✋' };

function OutcomePill({ v }) {
    if (v.status === 'skipped') return <span className="vbf-pill vbf-pill--skipped">⏭ Skipped</span>;
    if (!v.outcome) return null;
    return <span className={`vbf-pill ${v.outcome === 'order' ? 'vbf-pill--done' : v.outcome === 'follow_up' ? 'vbf-pill--warn' : 'vbf-pill--info'}`}>{OUTCOME_ICONS[v.outcome]} {outcomeLabel(v.outcome)}</span>;
}

function VisitCard({ v, showDate, visits }) {
    const type = placeTypeOf(v.place.type);
    const people = v.people.map(p => p.name || p.phone).filter(Boolean);
    return (
        <Link href={`/cloud/field/visit/${v._id}`} className="vbf-card vbf-hist">
            <div className="vbf-hist__top">
                <span className="vbf-hist__name">{type.icon} {v.place.name}</span>
                <OutcomePill v={v} />
            </div>
            <span className="vbf-hist__meta">
                {[v.place.area, showDate ? `${dayLabel(v.date)}${v.in ? `, ${timeIST(v.in)}` : ''}` : (v.in ? `${timeIST(v.in)} to ${timeIST(v.out)}` : ''), v.status === 'completed' && Number.isFinite(v.onSiteMin) ? formatMinutes(v.onSiteMin) : '', visits > 1 ? `${visits} visits` : ''].filter(Boolean).join(' · ')}
            </span>
            {v.status === 'skipped' && v.skipReason && <p className="vbf-hist__notes">{v.skipReason}</p>}
            {v.notes && <p className="vbf-hist__notes">{v.notes}</p>}
            {!v.notes && v.status === 'completed' && <p className="vbf-hist__none">No notes written</p>}
            <div className="vbf-hist__foot">
                {people.length > 0 && <span>👤 {people.slice(0, 3).join(', ')}{people.length > 3 ? ` +${people.length - 3}` : ''}</span>}
                {v.nextFollowUp && <span>📅 Follow up {dayLabel(v.nextFollowUp)}</span>}
                {v.documents > 0 && <span>🧾 {v.documents} quote{v.documents === 1 ? '' : 's'} or invoice{v.documents === 1 ? '' : 's'}</span>}
                {v.editedAt && <span>✏️ Updated</span>}
            </div>
        </Link>
    );
}

export default function FieldHistory() {
    const [mode, setMode] = useState('date');
    const [q, setQ] = useState('');
    const [asked, setAsked] = useState('');
    const [date, setDate] = useState('');
    const [rows, setRows] = useState(null);
    const [page, setPage] = useState(0);
    const [more, setMore] = useState(false);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const seq = useRef(0);

    // What is typed is sent half a second after the last key.
    useEffect(() => {
        const t = setTimeout(() => setAsked(q.trim()), 350);
        return () => clearTimeout(t);
    }, [q]);

    const load = useCallback(async (p) => {
        const mine = ++seq.current;
        setBusy(true);
        const params = new URLSearchParams({ mode, page: String(p) });
        if (asked) params.set('q', asked);
        if (date && mode === 'date') params.set('date', date);
        const r = await api(`/api/cloud/field/history?${params}`);
        if (mine !== seq.current) return;
        setBusy(false);
        if (!r.ok) { setError(r.offline ? 'No signal. History needs a connection.' : (r.data?.error || 'Could not load your history.')); if (p === 0) setRows([]); return; }
        setError('');
        const got = mode === 'places' ? r.data.places : r.data.visits;
        setRows(prev => (p === 0 || !prev ? got : [...prev, ...got]));
        setMore(!!r.data.hasMore);
        setPage(p);
    }, [mode, asked, date]);

    useEffect(() => { load(0); }, [load]);

    // By date: a heading for each day.
    const groups = [];
    if (mode === 'date' && rows) {
        for (const v of rows) {
            const last = groups[groups.length - 1];
            if (last && last.date === v.date) last.items.push(v);
            else groups.push({ date: v.date, items: [v] });
        }
    }

    return (
        <>
            <div className="vbf-top">
                <div style={{ flex: 1, minWidth: 0 }}>
                    <h1 className="vbf-top__title">History</h1>
                    <p className="vbf-top__sub">What you entered at your visits</p>
                </div>
            </div>

            <div className="vbf-find">
                <Search size={18} aria-hidden="true" />
                <input className="vbf-input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Hospital, area, note or person" aria-label="Search your history" />
                {q && <button type="button" className="vbf-icon-btn" onClick={() => setQ('')} aria-label="Clear search"><X size={18} aria-hidden="true" /></button>}
            </div>

            <div className="vbf-hist__controls">
                <div className="vbf-seg" role="radiogroup" aria-label="Show">
                    {[['date', 'By date'], ['places', 'By hospital']].map(([k, label]) => (
                        <button key={k} type="button" role="radio" aria-checked={mode === k} className={mode === k ? 'is-active' : ''} onClick={() => { setRows(null); setMode(k); }}>{label}</button>
                    ))}
                </div>
                {mode === 'date' && (
                    <label className="vbf-hist__date">
                        <span className="vbf-sr">Show one day</span>
                        <input className="vbf-input" type="date" value={date} max={new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })} onChange={e => { setRows(null); setDate(e.target.value); }} />
                        {date && <button type="button" className="vbf-btn vbf-btn--sm vbf-btn--ghost" onClick={() => { setRows(null); setDate(''); }}>All days</button>}
                    </label>
                )}
            </div>

            {error && <div className="vbf-flag" role="alert">{error}</div>}
            {rows === null && <div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>}
            {rows && rows.length === 0 && !error && (
                <div className="vbf-empty">
                    <span className="vbf-empty__icon" aria-hidden="true">🗂️</span>
                    <p>{asked || date ? 'Nothing matches that.' : 'Your finished visits will be listed here.'}</p>
                </div>
            )}

            {mode === 'date' && groups.map(g => (
                <section key={g.date} className="vbf-hist__group" aria-label={dayLabel(g.date, { long: true })}>
                    <h2 className="vbf-hist__day">{dayLabel(g.date, { long: true })}</h2>
                    {g.items.map(v => <VisitCard key={v._id} v={v} />)}
                </section>
            ))}
            {mode === 'places' && rows && rows.map(p => (
                <section key={p.last._id} className="vbf-hist__group">
                    <p className="vbf-hist__day">Last visit {dayLabel(p.last.date, { long: true })}</p>
                    <VisitCard v={p.last} visits={p.visits} />
                </section>
            ))}

            {more && (
                <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" disabled={busy} onClick={() => load(page + 1)}>{busy ? 'Loading…' : 'Show older'}</button>
            )}
        </>
    );
}
