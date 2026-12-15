'use client';
/**
 * Me: the rep's own record, read-only. Profile, this month's numbers and
 * streak, the attendance calendar and payslips. Attendance and pay are the
 * office's to change; this screen only shows them.
 */
import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, LogOut } from 'lucide-react';
import { useField } from '@/components/field/FieldShell';
import { api } from '@/components/field/api';
import { formatMinutes, formatDistance, formatRupees, dayLabel } from '@/components/field/fmt';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATUS_CLASS = { present: 'is-present', 'half-day': 'is-half', leave: 'is-leave', absent: 'is-absent' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function shiftMonth(ym, by) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + by, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthTitle(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${MONTHS[m - 1]} ${y}`;
}
function joined(v) {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
}
function initials(name) {
    return String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
}

export default function FieldMe() {
    const { me, signOut, refreshKey } = useField();
    const thisMonth = (me?.today || new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })).slice(0, 7);
    const [month, setMonth] = useState(thisMonth);
    const [att, setAtt] = useState(null);
    const [stats, setStats] = useState(null);
    const [slips, setSlips] = useState(null);

    const load = useCallback(async () => {
        const [a, s] = await Promise.all([api(`/api/cloud/field/attendance?month=${month}`), api(`/api/cloud/field/stats?month=${month}`)]);
        setAtt(a.ok ? a.data : null);
        setStats(s.ok ? s.data.stats : null);
    }, [month]);
    useEffect(() => { load(); }, [load, refreshKey]);
    useEffect(() => { api('/api/cloud/field/payslips').then(r => setSlips(r.ok ? r.data.payslips || [] : [])); }, []);

    const e = me?.employee || {};
    const days = att?.days || [];
    const lead = days.length ? (new Date(`${days[0].date}T12:00:00+05:30`).getUTCDay() + 6) % 7 : 0;
    const today = me?.today;

    return (
        <>
            <section className="vbf-card">
                <div className="vbf-profile">
                    <div className="vbf-avatar" aria-hidden="true">{initials(e.name)}</div>
                    <div>
                        <h1 className="vbf-profile__name">{e.name}</h1>
                        <p className="vbf-profile__title">{e.designation || 'Field sales'}{me?.business?.name ? ` · ${me.business.name}` : ''}</p>
                    </div>
                </div>
                <dl className="vbf-dl">
                    {e.employeeNumber && <><dt>Employee no.</dt><dd>{e.employeeNumber}</dd></>}
                    {e.dateOfJoining && <><dt>Joined</dt><dd>{joined(e.dateOfJoining)}</dd></>}
                    {e.phone && <><dt>Phone</dt><dd>{e.phone}</dd></>}
                    {e.email && <><dt>Email</dt><dd>{e.email}</dd></>}
                    <dt>Login</dt><dd>{me?.username}</dd>
                </dl>
            </section>

            <div className="vbf-cal__head">
                <button type="button" className="vbf-icon-btn" onClick={() => setMonth(m => shiftMonth(m, -1))} aria-label="Previous month"><ChevronLeft size={20} aria-hidden="true" /></button>
                <h2 className="vbf-cal__month">{monthTitle(month)}</h2>
                <button type="button" className="vbf-icon-btn" onClick={() => setMonth(m => shiftMonth(m, 1))} disabled={month >= thisMonth} aria-label="Next month"><ChevronRight size={20} aria-hidden="true" /></button>
            </div>

            {stats && stats.streak > 1 && (
                <div className="vbf-streak"><span className="vbf-streak__n">🔥 {stats.streak}</span><span>days in a row with every planned visit done</span></div>
            )}

            <section className="vbf-card">
                <h2 className="vbf-card__title">📊 Your month</h2>
                {stats ? (
                    <div className="vbf-kpis">
                        <div className="vbf-kpi"><span className="vbf-kpi__v">{stats.visitsDone}</span><span className="vbf-kpi__l">Visits done</span></div>
                        <div className="vbf-kpi"><span className="vbf-kpi__v">{stats.completionPct ?? 0}%</span><span className="vbf-kpi__l">Of planned visits</span></div>
                        <div className="vbf-kpi"><span className="vbf-kpi__v">{formatMinutes(stats.avgOnSiteMin)}</span><span className="vbf-kpi__l">Average time on site</span></div>
                        <div className="vbf-kpi"><span className="vbf-kpi__v">{formatDistance(stats.km)}</span><span className="vbf-kpi__l">Travelled (straight line)</span></div>
                        <div className="vbf-kpi"><span className="vbf-kpi__v">{stats.daysWorked}</span><span className="vbf-kpi__l">Days in the field</span></div>
                        <div className="vbf-kpi"><span className="vbf-kpi__v">{formatRupees(stats.ordersValue)}</span><span className="vbf-kpi__l">{stats.ordersCount} quote{stats.ordersCount === 1 ? '' : 's'} and invoice{stats.ordersCount === 1 ? '' : 's'}</span></div>
                    </div>
                ) : <p className="vbf-muted">No field days this month yet.</p>}
                {stats?.bestDay?.done > 0 && <p className="vbf-muted">🏅 Best day: {dayLabel(stats.bestDay.date)}, {stats.bestDay.done} visit{stats.bestDay.done === 1 ? '' : 's'}.</p>}
            </section>

            <section className="vbf-card" aria-label="Attendance">
                <h2 className="vbf-card__title">🗓 Attendance</h2>
                {att ? (
                    <>
                        <div className="vbf-cal__grid">
                            {DOW.map(d => <span key={d} className="vbf-cal__dow">{d}</span>)}
                            {Array.from({ length: lead }, (_, i) => <span key={`pad-${i}`} />)}
                            {days.map(d => {
                                const cls = [d.future ? 'is-future' : STATUS_CLASS[d.status] || '', d.date === today ? 'is-today' : ''].filter(Boolean).join(' ');
                                const label = `${dayLabel(d.date)}: ${d.status ? d.status.replace('-', ' ') : 'not marked'}${d.checkIn ? `, ${d.checkIn}${d.checkOut ? ` to ${d.checkOut}` : ''}` : ''}${d.visitsDone ? `, ${d.visitsDone} visits` : ''}`;
                                return (
                                    <span key={d.date} className={`vbf-cal__day ${cls}`} title={label} aria-label={label}>
                                        {Number(d.date.slice(8))}
                                        {d.visitsDone > 0 && <span className="vbf-cal__dot" aria-hidden="true">●</span>}
                                    </span>
                                );
                            })}
                        </div>
                        <div className="vbf-legend">
                            <span style={{ '--legend': 'var(--status-success-bg)' }}>Present {att.totals.present}</span>
                            <span style={{ '--legend': 'var(--status-warning-bg)' }}>Half day {att.totals.halfDay}</span>
                            <span style={{ '--legend': 'var(--status-info-bg)' }}>Leave {att.totals.leave}</span>
                            <span style={{ '--legend': 'var(--status-danger-bg)' }}>Absent {att.totals.absent}</span>
                        </div>
                        <p className="vbf-muted">Starting your day marks you present. The office keeps your attendance; ask them to correct a day.</p>
                    </>
                ) : <p className="vbf-muted">Loading…</p>}
            </section>

            <section className="vbf-card">
                <h2 className="vbf-card__title">💵 Payslips</h2>
                {slips === null && <p className="vbf-muted">Loading…</p>}
                {slips?.length === 0 && <p className="vbf-muted">No payslips yet. They appear here once the office finalises a month&apos;s payroll.</p>}
                {slips?.map(p => (
                    <div key={p.runNumber} className="vbf-slip">
                        <div>
                            <div style={{ fontWeight: 700 }}>{MONTHS[(p.month || 1) - 1]} {p.year}</div>
                            <div className="vbf-muted">Salary {formatRupees(p.baseSalary)}{p.deductions ? ` · less ${formatRupees(p.deductions)} (${p.unpaidDays} unpaid day${p.unpaidDays === 1 ? '' : 's'})` : ''}</div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                            <div className="vbf-slip__net">{formatRupees(p.netPay)}</div>
                            <span className={`vbf-pill ${p.status === 'paid' ? 'vbf-pill--done' : 'vbf-pill--info'}`}>{p.status === 'paid' ? 'Paid' : 'Final'}</span>
                        </div>
                    </div>
                ))}
            </section>

            <section className="vbf-card vbf-install">
                <h2 className="vbf-card__title">📲 Put this app on your home screen</h2>
                <ol>
                    <li><strong>Android (Chrome):</strong> tap ⋮ at the top right, then <em>Add to Home screen</em> or <em>Install app</em>.</li>
                    <li><strong>iPhone (Safari):</strong> tap the Share button, then <em>Add to Home Screen</em>.</li>
                </ol>
                <p className="vbf-muted">It then opens full screen like any other app, straight to your day.</p>
            </section>

            <button type="button" className="vbf-btn vbf-btn--danger vbf-btn--block" onClick={signOut}><LogOut size={18} aria-hidden="true" /> Sign out</button>
        </>
    );
}
