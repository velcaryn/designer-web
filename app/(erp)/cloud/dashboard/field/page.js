'use client';
/**
 * Field Board: where each rep is today, what they have done and how long it
 * took, refreshed every 30 seconds. A stop opens the full visit.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { formatMinutes, formatDistance, formatRupees, outcomeLabel, placeTypeOf } from '@/lib/cloud/field/constants';
import { Meter, RepState, timeIST, dayAndTime, todayIST, visitFlags, legText } from '@/components/cloud-app/field/fieldUi';
import VisitDrawer from '@/components/cloud-app/field/VisitDrawer';
import '@/components/cloud-app/field/fieldOffice.css';

export default function FieldBoard() {
    const [date, setDate] = useState(todayIST);
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    // ?visit=<id>, the link in a check-out alert, opens that visit. Read once
    // on the client: the dashboard renders nothing here on the server.
    const [open, setOpen] = useState(() => (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('visit') : null));
    const closeDrawer = useCallback(() => setOpen(null), []);

    const load = useCallback(async () => {
        try {
            const r = await fetch(`/api/cloud/erp/field/board?date=${date}`, { cache: 'no-store' });
            const d = await r.json();
            if (!r.ok) { setError(d.error || 'Could not load the board.'); return; }
            setData(d); setError('');
        } catch { setError('Network error.'); }
    }, [date]);

    useEffect(() => {
        load();
        const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
        return () => clearInterval(t);
    }, [load]);

    const board = data?.board || [];

    return (
        <div className="vfo">
            <div className="vfo-head">
                <div>
                    <h1 className="vfo-title">📍 Field board</h1>
                    <p className="vfo-sub">Where your reps are and how their day is going. Updates every 30 seconds.</p>
                </div>
                <div className="vfo-tools">
                    <label className="vfo-field">Day<input className="vfo-input" type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} /></label>
                    <button type="button" className="vfo-btn" onClick={load}><RefreshCw size={16} aria-hidden="true" /> Refresh</button>
                    <Link className="vfo-btn vfo-btn--primary" href="/cloud/dashboard/field/plan">Plan visits</Link>
                </div>
            </div>

            {error && <p className="vfo-muted" role="alert">{error}</p>}
            {data && board.length === 0 && (
                <div className="vfo-card vfo-empty">
                    <span style={{ fontSize: 40 }} aria-hidden="true">🧑‍💼</span>
                    <p>No field reps yet. In HR, open an employee, choose <strong>Create login</strong> and pick <strong>Field sales</strong>.</p>
                    <Link className="vfo-btn" href="/cloud/dashboard/erp/hr/employees">Go to HR</Link>
                </div>
            )}

            <div className="vfo-board">
                {board.map(({ rep, day, state, summary: s, visits }) => (
                    <section key={rep.employeeId} className="vfo-card" aria-label={rep.name}>
                        <div className="vfo-rep__head">
                            <div>
                                <h2 className="vfo-rep__name">{rep.name}</h2>
                                <span className="vfo-rep__role">{rep.designation || 'Field sales'}{rep.loginActive ? '' : ' · login switched off'}</span>
                                {rep.device && <span className="vfo-rep__device" title="A login works on one phone at a time">{/^(Windows|macOS|Linux|Chrome OS)\b/.test(rep.device) ? '💻' : '📱'} {rep.device}{rep.signedInAt ? ` since ${dayAndTime(rep.signedInAt)}` : ''}</span>}
                            </div>
                            <RepState state={state} />
                        </div>
                        <Meter done={s.done} total={s.total} />
                        <div className="vfo-figs">
                            {s.startAt && <span>Started <strong>{timeIST(s.startAt)}</strong></span>}
                            <span>On site <strong>{formatMinutes(s.onSiteMin)}</strong></span>
                            <span>Average <strong>{formatMinutes(s.avgOnSiteMin)}</strong></span>
                            <span>Travel <strong>{formatMinutes(s.travelMin)}</strong>, <strong>{formatDistance(s.km)}</strong></span>
                            {s.ordersCount > 0 && <span>Quotes and invoices <strong>{formatRupees(s.ordersValue)}</strong></span>}
                            {s.offsite > 0 && <span className="vfo-flag">⚠ {s.offsite} off-site check-in{s.offsite === 1 ? '' : 's'}</span>}
                            {day?.reopened?.length > 0 && <span className="vfo-flag">↺ Went on after ending the day at {day.reopened.map(x => timeIST(x.endedAt)).join(', ')}</span>}
                            {(() => {
                                const n = visits.reduce((c, v) => c + (v.warnings?.length || 0), 0) + (day?.warnings?.length || 0);
                                return n > 0 && <span className="vfo-flag" title="Signs that a location was not where the phone was. See each visit below.">⚠ {n} location warning{n === 1 ? '' : 's'}</span>;
                            })()}
                            {(day?.warnings || []).map(w => <span key={`${w.event}-${w.code}`} className="vfo-flag">⚠ {w.event === 'day_end' ? 'End day' : 'Start day'}: {w.text}</span>)}
                        </div>
                        {visits.length === 0 ? <p className="vfo-muted">No visits planned for this day.</p> : (
                            <ol className="vfo-timeline">
                                {visits.map((v, i) => {
                                    const cls = v.status === 'completed' ? ' is-done' : v.status === 'in_progress' ? ' is-live' : v.status === 'skipped' ? ' is-skipped' : '';
                                    const flags = visitFlags(v);
                                    const leg = legText(v.checkIn?.travel);
                                    return (
                                        <li key={v._id}>
                                            {leg && <div className="vfo-leg">🚗 {leg}</div>}
                                            <button type="button" className={`vfo-stop${cls}`} onClick={() => setOpen(v._id)}>
                                                <span className="vfo-stop__dot" aria-hidden="true">{v.status === 'completed' ? '✓' : i + 1}</span>
                                                <span>
                                                    <span className="vfo-stop__name">{placeTypeOf(v.place?.type).icon} {v.place?.name}</span>
                                                    <span className="vfo-stop__meta" style={{ display: 'block' }}>
                                                        {v.status === 'completed' ? `${outcomeLabel(v.outcome)}${v.contacts.length ? ` · met ${v.contacts[0].name}` : ''}${v.photos.length ? ' · 📇' : ''}${v.documents.length ? ` · 🧾 ${v.documents.length}` : ''}`
                                                            : v.status === 'skipped' ? `Skipped: ${v.skipReason}` : v.status === 'in_progress' ? 'There now' : (v.purpose || 'Planned')}
                                                    </span>
                                                    {flags.map(f => <span key={f} className="vfo-flag" style={{ display: 'block' }}>⚠ {f}</span>)}
                                                </span>
                                                <span className="vfo-stop__time">
                                                    {v.checkIn?.at ? timeIST(v.checkIn.at) : ''}
                                                    {v.checkOut?.at ? <><br />{timeIST(v.checkOut.at)}</> : ''}
                                                    {Number.isFinite(v.onSiteMin) ? <><br /><strong>{formatMinutes(v.onSiteMin)}</strong></> : ''}
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ol>
                        )}
                    </section>
                ))}
            </div>
            {open && <VisitDrawer visitId={open} onClose={closeDrawer} />}
        </div>
    );
}
