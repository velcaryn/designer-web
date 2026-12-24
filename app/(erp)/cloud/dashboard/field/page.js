'use client';
/**
 * Field Board: each rep's day, readable at a glance and accurate to the minute.
 *
 * Per rep: where they are now, the day in six figures, the outcomes as
 * filters, and every stop as one row that says, without opening it, when he
 * was there, whom he met, what came of it, what happens next and what he
 * wrote. Missing information is said in words, not left blank. Stops run in
 * the order they happened, so each travel leg sits under the stop it came
 * from. A row opens in place to the full visit (VisitDetails), whose
 * details load in the background right after the list.
 *
 * The second tab is every follow-up still owed, across days.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { formatMinutes, formatDistance, enteredLine, formatRupees, placeTypeOf, OUTCOMES } from '@/lib/cloud/field/constants';
import {
    Meter, RepState, timeIST, dayIST, dayAndTime, todayIST, addDaysKey, visitFlags,
    VisitBadge, OUTCOME_META, reportGaps, visitedOrder, legFrom, contactLine, dueText,
} from '@/components/cloud-app/field/fieldUi';
import { VisitDetails } from '@/components/cloud-app/field/VisitDrawer';
import FollowUpsList from '@/components/cloud-app/field/FollowUpsList';
import '@/components/cloud-app/field/fieldOffice.css';

const longDay = (key) => new Date(`${key}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

export default function FieldBoard() {
    const [date, setDate] = useState(todayIST);
    const [tab, setTab] = useState('visits');
    const [data, setData] = useState(null);
    const [followUps, setFollowUps] = useState(null);
    const [error, setError] = useState('');
    const [loadedAt, setLoadedAt] = useState(null);
    // Stops opened (shown in full under their row). ?visit=<id>, the link in an alert, opens that one.
    const [open, setOpen] = useState(() => {
        const id = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('visit') : null;
        return new Set(id ? [id] : []);
    });
    // Each visit's map links, photos, documents and place history, loaded in
    // the background straight after the list, so opening a stop is instant.
    const [details, setDetails] = useState({});
    const scrolled = useRef(false);

    const loadDetails = useCallback(async () => {
        try {
            const r = await fetch(`/api/cloud/erp/field/board/details?date=${date}`, { cache: 'no-store' });
            const d = await r.json();
            if (!r.ok) return;
            setDetails(d.details || {});
            for (const x of Object.values(d.details || {})) for (const src of x.photos || []) { const img = new Image(); img.src = src; }
        } catch { /* the list still works; an open stop says its details are loading */ }
    }, [date]);

    const loadFollowUps = useCallback(async () => {
        try {
            const r = await fetch('/api/cloud/erp/field/followups', { cache: 'no-store' });
            const d = await r.json();
            if (r.ok) setFollowUps(d.followUps || []);
        } catch { /* the tab says it could not load */ }
    }, []);

    const load = useCallback(async () => {
        try {
            const r = await fetch(`/api/cloud/erp/field/board?date=${date}`, { cache: 'no-store' });
            const d = await r.json();
            if (!r.ok) { setError(d.error || 'Could not load the board.'); return; }
            setData(d); setError(''); setLoadedAt(new Date());
            loadDetails();
            loadFollowUps();
        } catch { setError('Network error.'); }
    }, [date, loadDetails, loadFollowUps]);

    useEffect(() => {
        if (scrolled.current || !data || open.size !== 1) return;
        const [id] = open;
        document.getElementById(`visit-${id}`)?.scrollIntoView({ block: 'center' });
        scrolled.current = true;
    }, [data, open]);

    useEffect(() => {
        load();
        const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
        return () => clearInterval(t);
    }, [load]);

    const toggle = useCallback((id) => setOpen(s => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id); else n.add(id);
        return n;
    }), []);

    /** The office changed a visit (note, follow-up): show it at once, and refresh the follow-ups. */
    const onSaved = useCallback((nv) => {
        if (!nv) return;
        setData(d => d && ({ ...d, board: d.board.map(b => ({ ...b, visits: b.visits.map(v => (v._id === nv._id ? { ...v, ...nv } : v)) })) }));
        loadFollowUps();
    }, [loadFollowUps]);

    const board = data?.board || [];
    const today = todayIST();
    const fuCount = followUps?.length || 0;
    const fuUrgent = (followUps || []).filter(f => ['overdue', 'today', 'none'].includes(f.dueState.kind)).length;

    return (
        <div className="vfo">
            <div className="vfo-head">
                <div>
                    <h1 className="vfo-title">📍 Field board</h1>
                    <p className="vfo-sub">{longDay(date)}{date === today ? ' · today' : ''}</p>
                </div>
                <div className="vfo-tools">
                    <div className="vfo-daynav" role="group" aria-label="Day">
                        <button type="button" className="vfo-btn vfo-btn--icon" onClick={() => setDate(d => addDaysKey(d, -1))} aria-label="Previous day"><ChevronLeft size={18} aria-hidden="true" /></button>
                        <input className="vfo-input" type="date" aria-label="Day" value={date} max={addDaysKey(today, 30)} onChange={e => e.target.value && setDate(e.target.value)} />
                        <button type="button" className="vfo-btn vfo-btn--icon" onClick={() => setDate(d => addDaysKey(d, 1))} aria-label="Next day"><ChevronRight size={18} aria-hidden="true" /></button>
                        {date !== today && <button type="button" className="vfo-btn" onClick={() => setDate(today)}>Today</button>}
                    </div>
                    <button type="button" className="vfo-btn" onClick={load} title="The board also updates itself every 30 seconds">
                        <RefreshCw size={16} aria-hidden="true" /> {loadedAt ? `Updated ${timeIST(loadedAt)}` : 'Refresh'}
                    </button>
                    <Link className="vfo-btn vfo-btn--primary" href={`/cloud/dashboard/field/plan?date=${date < today ? today : date}`}>Plan visits</Link>
                </div>
            </div>

            <div className="vfo-tabs" role="tablist" aria-label="Field board">
                <button type="button" role="tab" aria-selected={tab === 'visits'} className={`vfo-tab${tab === 'visits' ? ' is-active' : ''}`} onClick={() => setTab('visits')}>Visits</button>
                <button type="button" role="tab" aria-selected={tab === 'followups'} className={`vfo-tab${tab === 'followups' ? ' is-active' : ''}`} onClick={() => setTab('followups')}>
                    Open follow-ups {followUps && <span className={`vfo-count${fuUrgent ? ' vfo-count--warn' : ''}`}>{fuCount}</span>}
                </button>
            </div>

            {error && <p className="vfo-muted" role="alert">{error}</p>}

            {tab === 'followups' ? (
                <FollowUpsList followUps={followUps} onChanged={loadFollowUps} />
            ) : (
                <>
                    {data && board.length === 0 && (
                        <div className="vfo-card vfo-empty">
                            <span style={{ fontSize: 40 }} aria-hidden="true">🧑‍💼</span>
                            <p>No field reps yet. In HR, open an employee, choose <strong>Create login</strong> and pick <strong>Field sales</strong>.</p>
                            <Link className="vfo-btn" href="/cloud/dashboard/erp/hr/employees">Go to HR</Link>
                        </div>
                    )}
                    {!data && !error && <p className="vfo-muted">Loading the board…</p>}
                    {board.map(b => (
                        <RepDay key={b.rep.employeeId} {...b} date={date} today={today} open={open} toggle={toggle} setOpen={setOpen} details={details} onSaved={onSaved} />
                    ))}
                </>
            )}
        </div>
    );
}

/** A time that never breaks between "8:54" and "am": a narrow tile wraps at the dash instead. */
const nb = (t) => t.replace(/\s/g, '\u00a0');
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

function RepDay({ rep, day, state, summary: s, visits, date, today, open, toggle, setOpen, details, onSaved }) {
    const [filter, setFilter] = useState('all');
    const [order, setOrder] = useState('visited');
    const byId = useMemo(() => new Map(visits.map(v => [v._id, v])), [visits]);

    const done = visits.filter(v => v.status === 'completed');
    const located = (v) => visitFlags(v).length > 0;
    const incomplete = (v) => reportGaps(v).length > 0;
    const counts = {
        all: visits.length,
        location: visits.filter(located).length,
        incomplete: visits.filter(incomplete).length,
        planned: visits.filter(v => v.status === 'planned').length,
        skipped: visits.filter(v => v.status === 'skipped').length,
        ...Object.fromEntries(OUTCOMES.map(o => [o.key, done.filter(v => v.outcome === o.key).length])),
    };
    const shown = (order === 'visited' ? visitedOrder(visits) : visits).filter(v => (
        filter === 'all' ? true : filter === 'location' ? located(v) : filter === 'incomplete' ? incomplete(v) : filter === 'planned' ? v.status === 'planned'
            : filter === 'skipped' ? v.status === 'skipped' : v.status === 'completed' && v.outcome === filter
    ));
    const shownIds = shown.map(v => v._id);
    const allOpen = shownIds.length > 0 && shownIds.every(id => open.has(id));

    const withNotes = done.filter(v => String(v.notes || '').trim()).length;
    const withPerson = done.filter(v => (v.contacts || []).some(c => c.name)).length;
    const withCard = done.filter(v => (v.photos || []).length).length;
    const endAt = day?.end?.at || null;
    const isToday = date === today;
    const workedMin = s.startAt ? Math.round(((endAt ? new Date(endAt) : (isToday ? new Date() : null))?.getTime() - new Date(s.startAt).getTime()) / 60000) : null;
    const warnCount = visits.reduce((c, v) => c + visitFlags(v).length, 0) + (day?.warnings?.length || 0);

    const chips = [
        { key: 'all', label: 'All stops', icon: '' },
        { key: 'location', label: 'Location issue', icon: '⚠' },
        { key: 'incomplete', label: 'Report incomplete', icon: '✎' },
        ...OUTCOMES.map(o => ({ key: o.key, label: o.label, icon: OUTCOME_META[o.key].icon })),
        { key: 'planned', label: 'Not visited yet', icon: '🗒' },
        { key: 'skipped', label: 'Skipped', icon: '⏭' },
    ].filter(c => c.key === 'all' || counts[c.key] > 0);

    return (
        <section className="vfo-card vfo-rep" aria-label={rep.name}>
            <div className="vfo-rep__head">
                <div className="vfo-rep__who">
                    <span className="vfo-avatar" aria-hidden="true">{initials(rep.name)}</span>
                    <div>
                        <h2 className="vfo-rep__name">{rep.name}</h2>
                        <span className="vfo-rep__role">{rep.designation || 'Field sales'}{rep.loginActive ? '' : ' · login switched off'}
                            {rep.device ? ` · ${/^(Windows|macOS|Linux|Chrome OS)\b/.test(rep.device) ? '💻' : '📱'} ${rep.device}${rep.signedInAt ? ` since ${dayAndTime(rep.signedInAt)}` : ''}` : ''}</span>
                    </div>
                </div>
                <RepState state={state} />
            </div>

            {(warnCount > 0 || day?.reopened?.length > 0) && (
                <div className="vfo-rep__alerts">
                    {warnCount > 0 && <span className="vfo-flag">⚠ {warnCount} location warning{warnCount === 1 ? '' : 's'}: see the stops marked ⚠</span>}
                    {(day?.warnings || []).map(w => <span key={`${w.event}-${w.code}`} className="vfo-flag">⚠ {w.event === 'day_end' ? 'End day' : 'Start day'}: {w.text}</span>)}
                    {day?.reopened?.length > 0 && <span className="vfo-flag">↺ Went on after ending the day at {day.reopened.map(x => timeIST(x.endedAt)).join(', ')}</span>}
                </div>
            )}

            <div className="vfo-kpis vfo-kpis--day">
                <div className="vfo-kpi">
                    <span className="vfo-kpi__label">Visits done</span>
                    <span className="vfo-kpi__value">{s.done} <span className="vfo-kpi__of">of {s.total}</span></span>
                    <Meter done={s.done} total={s.total} />
                </div>
                <div className="vfo-kpi">
                    <span className="vfo-kpi__label">Working day</span>
                    <span className="vfo-kpi__value vfo-kpi__value--sm">{s.startAt ? `${nb(timeIST(s.startAt))} – ${endAt ? nb(timeIST(endAt)) : isToday ? 'now' : 'no end'}` : 'Not started'}</span>
                    <span className="vfo-kpi__note">{Number.isFinite(workedMin) && workedMin >= 0 ? `${formatMinutes(workedMin)}${endAt ? '' : ' so far'}` : ''}</span>
                </div>
                <div className="vfo-kpi">
                    <span className="vfo-kpi__label">Time at places</span>
                    <span className="vfo-kpi__value">{formatMinutes(s.onSiteMin)}</span>
                    <span className="vfo-kpi__note">{s.avgOnSiteMin ? `${formatMinutes(s.avgOnSiteMin)} a visit on average` : ''}</span>
                </div>
                <div className="vfo-kpi">
                    <span className="vfo-kpi__label">Travel</span>
                    <span className="vfo-kpi__value">{formatMinutes(s.travelMin)}</span>
                    {enteredLine(s, rep.name) && <span className="vfo-kpi__note vfo-kpi__note--entered">{enteredLine(s, rep.name)}</span>}
                    <span className="vfo-kpi__note">{s.km > 0 ? `${formatDistance(s.km)}, straight line` : s.travelMin > 0 ? 'Distance not measured: no location at the start' : ''}</span>
                </div>
                <div className="vfo-kpi">
                    <span className="vfo-kpi__label">Quotes and invoices</span>
                    <span className="vfo-kpi__value">{formatRupees(s.ordersValue)}</span>
                    <span className="vfo-kpi__note">{s.ordersCount} document{s.ordersCount === 1 ? '' : 's'}</span>
                </div>
                <div className={`vfo-kpi${done.length && withNotes < done.length / 2 ? ' vfo-kpi--warn' : ''}`}>
                    <span className="vfo-kpi__label">Report detail</span>
                    <span className="vfo-kpi__value">{withNotes} <span className="vfo-kpi__of">of {done.length} with notes</span></span>
                    <span className="vfo-kpi__note">{withPerson} named a person · {withCard} card photo{withCard === 1 ? '' : 's'}</span>
                </div>
            </div>

            {visits.length === 0 ? (
                <div className="vfo-empty">
                    <p>No visits planned for {date === today ? 'today' : dayIST(date)}.</p>
                    {date >= today && <Link className="vfo-btn" href={`/cloud/dashboard/field/plan?date=${date}&employeeId=${rep.employeeId}`}>Plan {rep.name.split(' ')[0]}&apos;s day</Link>}
                </div>
            ) : (
                <>
                    <div className="vfo-listbar">
                        <div className="vfo-chips" role="group" aria-label="Show">
                            {chips.map(c => (
                                <button key={c.key} type="button" aria-pressed={filter === c.key} className={`vfo-chip${filter === c.key ? ' is-active' : ''}${c.key === 'location' || c.key === 'incomplete' ? ' vfo-chip--warn' : ''}`} onClick={() => setFilter(c.key)}>
                                    {c.icon && <span aria-hidden="true">{c.icon}</span>} {c.label} <span className="vfo-chip__n">{counts[c.key]}</span>
                                </button>
                            ))}
                        </div>
                        <div className="vfo-listbar__end">
                            <div className="vfo-seg" role="group" aria-label="Order">
                                <button type="button" aria-pressed={order === 'visited'} className={`vfo-seg__btn${order === 'visited' ? ' is-active' : ''}`} onClick={() => setOrder('visited')}>As visited</button>
                                <button type="button" aria-pressed={order === 'planned'} className={`vfo-seg__btn${order === 'planned' ? ' is-active' : ''}`} onClick={() => setOrder('planned')}>As planned</button>
                            </div>
                            <button type="button" className="vfo-btn vfo-btn--sm" onClick={() => setOpen(o => { const n = new Set(o); for (const id of shownIds) { if (allOpen) n.delete(id); else n.add(id); } return n; })}>{allOpen ? 'Close all' : 'Open all'}</button>
                        </div>
                    </div>

                    <div className="vfo-visits" role="list">
                        <div className="vfo-vrow vfo-vrow--head" aria-hidden="true">
                            <span>Time</span><span>Place</span><span>Met</span><span>Outcome</span><span>Next step</span><span>Notes</span><span />
                        </div>
                        {shown.length === 0 && <p className="vfo-muted vfo-visits__none">No stops match.</p>}
                        {shown.map(v => {
                            const isOpen = open.has(v._id);
                            const flags = visitFlags(v);
                            const leg = order === 'visited' && filter === 'all' ? legFrom(v.checkIn?.travel, byId) : '';
                            const cls = v.status === 'completed' ? ' is-done' : v.status === 'in_progress' ? ' is-live' : v.status === 'skipped' ? ' is-skipped' : ' is-planned';
                            const named = (v.contacts || []);
                            return (
                                <div key={v._id} id={`visit-${v._id}`} role="listitem" className="vfo-vitem">
                                    {leg && <div className={`vfo-leg2${v.checkIn.travel.minutes > 60 ? ' is-long' : ''}`}><span aria-hidden="true">🚗</span> {leg}{v.checkIn.travel.minutes > 60 ? ' · long gap' : ''}</div>}
                                    <button type="button" className={`vfo-vrow${cls}${isOpen ? ' is-open' : ''}`} onClick={() => toggle(v._id)} aria-expanded={isOpen} aria-controls={`visit-more-${v._id}`}>
                                        <span className="vfo-vrow__time">
                                            {v.checkIn?.at ? (
                                                <>
                                                    <strong>{timeIST(v.checkIn.at)}</strong>
                                                    <span>{v.checkOut?.at ? `to ${timeIST(v.checkOut.at)}` : v.status === 'in_progress' ? 'still there' : ''}</span>
                                                    {Number.isFinite(v.onSiteMin) && <span className="vfo-vrow__dur">{formatMinutes(v.onSiteMin)}</span>}
                                                </>
                                            ) : <span className="vfo-none">Stop {v.seq} in plan</span>}
                                        </span>
                                        <span className="vfo-vrow__place">
                                            <span className="vfo-vrow__name">{placeTypeOf(v.place?.type).icon} {v.place?.name}</span>
                                            <span className="vfo-vrow__sub">{placeTypeOf(v.place?.type).label}{v.place?.area ? ` · ${v.place.area}` : ''}{v.planned ? '' : ' · added by the rep'}</span>
                                            {v.followUp?.date && <span className="vfo-followtag">📅 Follow-up of {dayIST(v.followUp.date)}</span>}
                                            {flags.length > 0 && <span className="vfo-flag">⚠ {flags.length === 1 ? flags[0] : `${flags.length} warnings`}</span>}
                                        </span>
                                        <span className="vfo-vrow__met">
                                            <span className="vfo-vrow__label">Met</span>
                                            {named.length ? <>{contactLine(named[0])}{named.length > 1 && <span className="vfo-vrow__sub">+{named.length - 1} more</span>}</>
                                                : v.status === 'completed' ? <span className="vfo-none">{v.outcome === 'not_met' ? 'Nobody met' : 'Not recorded'}</span> : <span className="vfo-none">-</span>}
                                        </span>
                                        <span className="vfo-vrow__outcome"><VisitBadge v={v} />{v.status === 'skipped' && v.skipReason && <span className="vfo-vrow__sub">{v.skipReason}</span>}</span>
                                        <span className="vfo-vrow__next">
                                            <span className="vfo-vrow__label">Next step</span>
                                            <NextStep v={v} today={today} />
                                        </span>
                                        <span className="vfo-vrow__notes">
                                            <span className="vfo-vrow__label">Notes</span>
                                            {v.notes ? <span className="vfo-vrow__notetext">{v.notes}</span> : v.status === 'completed' ? <span className="vfo-none">No notes</span> : v.purpose ? <span className="vfo-vrow__sub">Office: {v.purpose}</span> : <span className="vfo-none">-</span>}
                                            {v.office?.note && <span className="vfo-vrow__office">🏢 {v.office.note}</span>}
                                        </span>
                                        <ChevronDown size={18} className="vfo-vrow__chev" aria-hidden="true" />
                                    </button>
                                    {isOpen && (
                                        <div id={`visit-more-${v._id}`} className="vfo-vrow__more">
                                            <VisitDetails v={v} details={details[v._id] || null} visitsById={byId} onSaved={onSaved} />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </>
            )}
        </section>
    );
}

/** What happens next at a stop, in a few words. */
function NextStep({ v, today }) {
    if (v.status !== 'completed') return <span className="vfo-none">-</span>;
    if (v.outcome === 'follow_up') {
        if (v.followUpClosed) return <span className="vfo-ok">✓ Follow-up done</span>;
        if (!v.nextFollowUp) return <span className="vfo-pill vfo-pill--warning">📅 Follow-up, no date</span>;
        const days = Math.round((Date.parse(`${v.nextFollowUp}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
        const due = dueText(days < 0 ? { kind: 'overdue', days: -days } : days === 0 ? { kind: 'today' } : { kind: days <= 3 ? 'soon' : 'later', days }, v.nextFollowUp);
        return <span className={`vfo-pill vfo-pill--${due.tone}`}>📅 {days === 0 ? 'Follow up today' : days < 0 ? `Follow-up ${due.text.toLowerCase()}` : `Follow up ${dayIST(v.nextFollowUp)}`}</span>;
    }
    if (v.outcome === 'order') return <span>Process the order</span>;
    if (v.outcome === 'not_met') return <span className="vfo-muted">Try again another day</span>;
    return <span className="vfo-none">None set</span>;
}
