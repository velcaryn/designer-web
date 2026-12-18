'use client';
/**
 * Every follow-up the reps still owe, across days (GET /api/cloud/erp/field/followups):
 * the most urgent first, each with what the last visit found, whether it is
 * already planned, and the office's controls: set the date, mark it done,
 * plan the visit. A follow-up leaves this list when the place is visited
 * again or the office marks it done.
 */
import { useState } from 'react';
import Link from 'next/link';
import { placeTypeOf } from '@/lib/cloud/field/constants';
import { dayIST, todayIST, dueText } from './fieldUi';

const GROUPS = [
    { key: 'overdue', label: 'Overdue', kinds: ['overdue'] },
    { key: 'today', label: 'Due today', kinds: ['today'] },
    { key: 'none', label: 'No date set', kinds: ['none'] },
    { key: 'upcoming', label: 'Coming up', kinds: ['soon', 'later'] },
];

export default function FollowUpsList({ followUps, onChanged }) {
    const [show, setShow] = useState('all');
    const [rep, setRep] = useState('');
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');

    if (followUps === null) return <p className="vfo-muted">Loading the follow-ups…</p>;
    const reps = [...new Map(followUps.map(f => [f.employeeId, f.employeeName])).entries()];
    const mine = followUps.filter(f => !rep || f.employeeId === rep);
    const group = GROUPS.find(g => g.key === show);
    const list = group ? mine.filter(f => group.kinds.includes(f.dueState.kind)) : mine;
    const today = todayIST();

    async function patch(f, body, what) {
        setBusy(`${f.visitId}:${what}`); setError('');
        try {
            const r = await fetch(`/api/cloud/erp/field/visits/${f.visitId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) setError(d.error || 'Could not save.');
            else await onChanged?.();
        } catch { setError('Network error.'); } finally { setBusy(''); }
    }

    return (
        <section className="vfo-card" aria-label="Open follow-ups">
            <div className="vfo-listbar">
                <div className="vfo-chips" role="group" aria-label="Show">
                    <button type="button" aria-pressed={show === 'all'} className={`vfo-chip${show === 'all' ? ' is-active' : ''}`} onClick={() => setShow('all')}>All open <span className="vfo-chip__n">{mine.length}</span></button>
                    {GROUPS.map(g => {
                        const n = mine.filter(f => g.kinds.includes(f.dueState.kind)).length;
                        return n > 0 && (
                            <button key={g.key} type="button" aria-pressed={show === g.key} className={`vfo-chip${show === g.key ? ' is-active' : ''}${g.key !== 'upcoming' ? ' vfo-chip--warn' : ''}`} onClick={() => setShow(g.key)}>
                                {g.label} <span className="vfo-chip__n">{n}</span>
                            </button>
                        );
                    })}
                </div>
                {reps.length > 1 && (
                    <label className="vfo-field vfo-field--inline">Rep
                        <select className="vfo-select" value={rep} onChange={e => setRep(e.target.value)}>
                            <option value="">Everyone</option>
                            {reps.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                        </select>
                    </label>
                )}
            </div>
            {error && <p className="vfo-flag" role="alert">{error}</p>}

            {followUps.length === 0 ? (
                <div className="vfo-empty"><p>No follow-ups owed. A visit that ends in <strong>Follow-up needed</strong> appears here until the place is visited again or you mark it done.</p></div>
            ) : list.length === 0 ? <p className="vfo-muted">None in this group.</p> : (
                <div className="vfo-fus" role="list">
                    <div className="vfo-fu vfo-fu--head" aria-hidden="true"><span>Due</span><span>Place</span><span>Last visit</span><span>Plan</span><span /></div>
                    {list.map(f => {
                        const due = dueText(f.dueState, f.due);
                        const planDate = f.due && f.due > today ? f.due : today;
                        return (
                            <div key={f.visitId} className="vfo-fu" role="listitem">
                                <span className="vfo-fu__due"><span className={`vfo-pill vfo-pill--${due.tone}`}>{due.text}</span></span>
                                <span className="vfo-fu__place">
                                    <span className="vfo-vrow__name">{placeTypeOf(f.place.type).icon} {f.place.name}</span>
                                    <span className="vfo-vrow__sub">{[f.place.area, f.place.phone].filter(Boolean).join(' · ')}</span>
                                </span>
                                <span className="vfo-fu__last">
                                    <span><strong>{dayIST(f.visitDate)}</strong>{reps.length > 1 || !f.employeeName ? '' : ` · ${f.employeeName}`}</span>
                                    <span>{f.met.length ? `Met ${f.met.join('; ')}` : <span className="vfo-none">Nobody named</span>}</span>
                                    <span>{f.notes ? `“${f.notes}”` : <span className="vfo-none">No notes</span>}</span>
                                    {f.officeNote && <span className="vfo-vrow__office">🏢 {f.officeNote}</span>}
                                </span>
                                <span className="vfo-fu__plan">
                                    {f.planned ? <span className="vfo-ok">✓ Planned for {dayIST(f.planned.date)}</span> : <span className="vfo-none">Not planned yet</span>}
                                </span>
                                <span className="vfo-fu__act">
                                    <label className="vfo-field">Due on
                                        <input className="vfo-input vfo-input--sm" type="date" value={f.due || ''} disabled={!!busy}
                                            onChange={e => patch(f, { nextFollowUp: e.target.value || null }, 'date')} />
                                    </label>
                                    <span className="vfo-fu__btns">
                                        {!f.planned && <Link className="vfo-btn vfo-btn--sm vfo-btn--primary" href={`/cloud/dashboard/field/plan?date=${planDate}&employeeId=${f.employeeId}`}>Plan visit</Link>}
                                        <button type="button" className="vfo-btn vfo-btn--sm" disabled={!!busy} onClick={() => patch(f, { followUpClosed: true }, 'close')}>{busy === `${f.visitId}:close` ? 'Saving…' : '✓ Mark done'}</button>
                                    </span>
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
