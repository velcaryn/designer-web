'use client';
/**
 * Field Reports: how the visits went over a period. Headline figures, each
 * rep against the others, each day, each place, and every visit, which opens
 * in full and exports to CSV.
 *
 * Distances are straight lines between check-ins, not road distance. Under
 * them, marked "entered", is what the rep gave on ending the day.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import { Download } from 'lucide-react';
import { formatMinutes, formatDistance, formatEnteredKm, formatRupees, outcomeLabel, placeTypeOf } from '@/lib/cloud/field/constants';
import { Kpi, Meter, timeIST, dayIST, todayIST, addDaysKey, visitFlags } from '@/components/cloud-app/field/fieldUi';
import VisitDrawer from '@/components/cloud-app/field/VisitDrawer';
import '@/components/cloud-app/field/fieldOffice.css';

const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const sum = (xs) => xs.reduce((a, b) => a + (Number(b) || 0), 0);

// A cell starting with = + - @ would run as a formula when the CSV is opened
// in a spreadsheet; notes and names are typed by people, so quote those.
const safeCell = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/** What the rep entered for the day, under the distance measured from the check-ins. */
function Entered({ km, note = '' }) {
    const given = formatEnteredKm(km);
    if (!given && !note) return null;
    return <span className="vfo-entered">{given && `${given} entered`}{given && note && ': '}{note && `“${note}”`}</span>;
}

export default function FieldReports() {
    const [to, setTo] = useState(todayIST);
    const [from, setFrom] = useState(() => addDaysKey(todayIST(), -6));
    const [employeeId, setEmployeeId] = useState('');
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [open, setOpen] = useState(null);
    const closeDrawer = useCallback(() => setOpen(null), []);

    const load = useCallback(async () => {
        const qs = new URLSearchParams({ from, to, ...(employeeId ? { employeeId } : {}) });
        try {
            const r = await fetch(`/api/cloud/erp/field/reports?${qs}`, { cache: 'no-store' });
            const d = await r.json();
            if (!r.ok) { setError(d.error || 'Could not load the report.'); return; }
            setData(d); setError('');
        } catch { setError('Network error.'); }
    }, [from, to, employeeId]);
    useEffect(() => { load(); }, [load]);

    const visits = useMemo(() => data?.visits || [], [data]);
    const k = useMemo(() => {
        const planned = visits.filter(v => v.planned);
        const done = visits.filter(v => v.status === 'completed');
        const legs = visits.map(v => v.checkIn?.travel).filter(Boolean);
        const docs = visits.flatMap(v => v.documents || []);
        return {
            done: done.length, planned: planned.length,
            plannedDone: planned.filter(v => v.status === 'completed').length,
            unplanned: visits.length - planned.length,
            avgOnSite: avg(done.map(v => v.onSiteMin).filter(Number.isFinite)),
            avgTravel: avg(legs.map(l => l.minutes).filter(Number.isFinite)),
            km: Math.round(sum(legs.map(l => l.km)) * 10) / 10,
            orders: docs.length, ordersValue: sum(docs.map(d => d.grandTotal)),
            offsite: visits.filter(v => v.checkIn?.offsite).length,
            skipped: visits.filter(v => v.status === 'skipped').length,
            days: sum((data?.reps || []).map(r => r.daysWorked)),
            enteredKm: Math.round(sum((data?.reps || []).map(r => r.enteredKm)) * 10) / 10,
            enteredDays: sum((data?.reps || []).map(r => r.enteredDays)),
        };
    }, [visits, data]);

    const perDay = useMemo(() => (data?.reps || []).flatMap(r => r.perDay.map(d => ({ ...d, rep: r.name }))).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.rep.localeCompare(b.rep))), [data]);

    function exportCsv() {
        const rows = visits.map(v => ({
            Date: v.date, Rep: safeCell(v.employeeName), Place: safeCell(v.place?.name || ''), Type: placeTypeOf(v.place?.type).label, Area: safeCell(v.place?.area || ''),
            Planned: v.planned ? 'Yes' : 'Added by rep', Status: v.status,
            'Check in': timeIST(v.checkIn?.at), 'Check out': timeIST(v.checkOut?.at), 'On site (min)': v.onSiteMin ?? '',
            'Travel (min)': v.checkIn?.travel?.minutes ?? '', 'Distance (km, straight line)': v.checkIn?.travel?.km ?? '',
            Outcome: outcomeLabel(v.outcome), 'Follow up': v.nextFollowUp || '',
            'People met': safeCell(v.contacts.map(c => [c.name, c.designation, c.phone].filter(Boolean).join(' / ')).join('; ')),
            Notes: safeCell(v.notes || ''), Flags: safeCell(visitFlags(v).join('; ')), 'Skip reason': safeCell(v.skipReason || ''),
            Documents: v.documents.length, 'Quoted and invoiced (Rs)': sum(v.documents.map(d => d.grandTotal)),
        }));
        const blob = new Blob([`﻿${Papa.unparse(rows)}`], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `field-visits-${from}-to-${to}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }

    return (
        <div className="vfo">
            <div className="vfo-head">
                <div>
                    <h1 className="vfo-title">📈 Field reports</h1>
                    <p className="vfo-sub">Visits, time on site and travel. Distances are straight lines between check-ins.</p>
                </div>
                <div className="vfo-tools">
                    <label className="vfo-field">From<input className="vfo-input" type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
                    <label className="vfo-field">To<input className="vfo-input" type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} /></label>
                    <label className="vfo-field">Rep
                        <select className="vfo-select" value={employeeId} onChange={e => setEmployeeId(e.target.value)}>
                            <option value="">All reps</option>
                            {(data?.reps || []).map(r => <option key={r.employeeId} value={r.employeeId}>{r.name}</option>)}
                        </select>
                    </label>
                    <button type="button" className="vfo-btn" onClick={exportCsv} disabled={!visits.length}><Download size={16} aria-hidden="true" /> CSV</button>
                </div>
            </div>
            {error && <p className="vfo-muted" role="alert">{error}</p>}
            {data && data.from !== from && <p className="vfo-muted">Showing {dayIST(data.from)} to {dayIST(data.to)}: a report covers at most 93 days.</p>}

            {data && (
                <>
                    <div className="vfo-kpis">
                        <Kpi label="Visits done" value={k.done} note={`${k.plannedDone} of ${k.planned} planned${k.unplanned ? `, ${k.unplanned} added by reps` : ''}`} />
                        <Kpi label="Planned visits done" value={k.planned ? `${Math.round((k.plannedDone / k.planned) * 100)}%` : 'None'} note={k.skipped ? `${k.skipped} skipped` : undefined} />
                        <Kpi label="Average time on site" value={formatMinutes(k.avgOnSite)} />
                        <Kpi label="Average travel between stops" value={formatMinutes(k.avgTravel)} />
                        <Kpi label="Distance (straight line)" value={formatDistance(k.km)} note={k.enteredDays ? `${formatEnteredKm(k.enteredKm)} entered by reps for ${k.enteredDays} day${k.enteredDays === 1 ? '' : 's'}` : undefined} />
                        <Kpi label="Quotes and invoices" value={formatRupees(k.ordersValue)} note={`${k.orders} document${k.orders === 1 ? '' : 's'}`} />
                        <Kpi label="Off-site check-ins" value={k.offsite} note="Over 300 m from the place's pin" />
                        <Kpi label="Days in the field" value={k.days} />
                    </div>

                    {(data.reps || []).length > 0 && (
                        <section className="vfo-card">
                            <h2 className="vfo-card__title">By rep</h2>
                            <div className="vfo-table-wrap">
                                <table className="vfo-table">
                                    <thead><tr><th>Rep</th><th>Planned visits done</th><th className="num">Days</th><th className="num">Visits</th><th className="num">Per day</th><th className="num">Avg on site</th><th className="num">Avg travel</th><th className="num">Distance</th><th className="num">Quoted and invoiced</th><th className="num">Off-site</th></tr></thead>
                                    <tbody>
                                        {data.reps.map(r => (
                                            <tr key={r.employeeId}>
                                                <td><strong>{r.name}</strong></td>
                                                <td style={{ minWidth: 160 }}><Meter done={visits.filter(v => v.employeeId === r.employeeId && v.planned && v.status === 'completed').length} total={r.planned} /></td>
                                                <td className="num">{r.daysWorked}</td>
                                                <td className="num">{r.done}{r.unplanned ? ` (${r.unplanned} own)` : ''}</td>
                                                <td className="num">{r.visitsPerDay ?? ''}</td>
                                                <td className="num">{formatMinutes(r.avgOnSiteMin)}</td>
                                                <td className="num">{formatMinutes(r.avgTravelMin)}</td>
                                                <td className="num">{formatDistance(r.km)}<Entered km={r.enteredKm} /></td>
                                                <td className="num">{formatRupees(r.ordersValue)}</td>
                                                <td className="num">{r.offsite || ''}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </section>
                    )}

                    <section className="vfo-card">
                        <h2 className="vfo-card__title">By day</h2>
                        {perDay.length === 0 ? <p className="vfo-muted">No field days in this period.</p> : (
                            <div className="vfo-table-wrap">
                                <table className="vfo-table">
                                    <thead><tr><th>Day</th><th>Rep</th><th>Started</th><th>Ended</th><th className="num">Done</th><th className="num">Skipped</th><th className="num">On site</th><th className="num">Avg on site</th><th className="num">Travel</th><th className="num">Distance</th><th className="num">Quoted and invoiced</th></tr></thead>
                                    <tbody>
                                        {perDay.map(d => (
                                            <tr key={`${d.date}-${d.rep}`}>
                                                <td>{dayIST(d.date)}</td>
                                                <td>{d.rep}</td>
                                                <td>{timeIST(d.startAt)}</td>
                                                <td>{timeIST(d.endAt)}</td>
                                                <td className="num">{d.done}/{d.total}</td>
                                                <td className="num">{d.skipped || ''}</td>
                                                <td className="num">{formatMinutes(d.onSiteMin)}</td>
                                                <td className="num">{formatMinutes(d.avgOnSiteMin)}</td>
                                                <td className="num">{formatMinutes(d.travelMin)}</td>
                                                <td className="num">{formatDistance(d.km)}<Entered km={d.enteredKm} note={d.enteredNote} /></td>
                                                <td className="num">{d.ordersValue ? formatRupees(d.ordersValue) : ''}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <section className="vfo-card">
                        <h2 className="vfo-card__title">Places covered</h2>
                        {(data.coverage || []).length === 0 ? <p className="vfo-muted">No visits in this period.</p> : (
                            <div className="vfo-table-wrap">
                                <table className="vfo-table">
                                    <thead><tr><th>Place</th><th>Area</th><th className="num">Visits</th><th className="num">Avg on site</th><th>Last visit</th></tr></thead>
                                    <tbody>
                                        {data.coverage.map(p => (
                                            <tr key={p.clientId || p.name}>
                                                <td>{placeTypeOf(p.type).icon} {p.name}</td>
                                                <td>{p.area}</td>
                                                <td className="num">{p.visits}</td>
                                                <td className="num">{formatMinutes(p.avgOnSiteMin)}</td>
                                                <td>{p.lastVisit ? dayIST(p.lastVisit) : 'Not yet'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <section className="vfo-card">
                        <h2 className="vfo-card__title">Every visit ({visits.length})</h2>
                        {visits.length === 0 ? <p className="vfo-muted">No visits in this period.</p> : (
                            <div className="vfo-table-wrap">
                                <table className="vfo-table">
                                    <thead><tr><th>Day</th><th>Rep</th><th>Place</th><th>In</th><th>Out</th><th className="num">On site</th><th className="num">Travel</th><th>Outcome</th><th>Notes</th></tr></thead>
                                    <tbody>
                                        {visits.map(v => {
                                            const flags = visitFlags(v);
                                            return (
                                                <tr key={v._id} className="is-click" tabIndex={0} onClick={() => setOpen(v._id)} onKeyDown={e => { if (e.key === 'Enter') setOpen(v._id); }}>
                                                    <td>{dayIST(v.date)}</td>
                                                    <td>{v.employeeName}</td>
                                                    <td>{placeTypeOf(v.place?.type).icon} {v.place?.name}{v.planned ? '' : ' · own'}{flags.length ? <span className="vfo-flag" style={{ display: 'block' }}>⚠ {flags[0]}</span> : null}</td>
                                                    <td>{timeIST(v.checkIn?.at)}</td>
                                                    <td>{timeIST(v.checkOut?.at)}</td>
                                                    <td className="num">{formatMinutes(v.onSiteMin)}</td>
                                                    <td className="num">{v.checkIn?.travel ? `${formatMinutes(v.checkIn.travel.minutes)} · ${formatDistance(v.checkIn.travel.km)}` : ''}</td>
                                                    <td>{v.status === 'skipped' ? `Skipped: ${v.skipReason}` : v.status === 'planned' ? 'Not visited' : outcomeLabel(v.outcome)}</td>
                                                    <td style={{ maxWidth: 260 }}>{(v.notes || '').slice(0, 120)}{(v.notes || '').length > 120 ? '…' : ''}</td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>
                </>
            )}
            {open && <VisitDrawer visitId={open} onClose={closeDrawer} />}
        </div>
    );
}
