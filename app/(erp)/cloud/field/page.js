'use client';
/**
 * Today: the rep's day at a glance. Progress, the stops the office planned in
 * order, the one in progress, and the two taps that bracket the day: Start my
 * day and End my day.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import { Bell, Map as MapIcon, Navigation, Phone, Plus } from 'lucide-react';
import { useField } from '@/components/field/FieldShell';
import { api } from '@/components/field/api';
import { getFix } from '@/components/field/location';
import { sendOrQueue } from '@/components/field/queue';
import { cachedDay, saveDay } from '@/components/field/cache';
import ProgressRing from '@/components/field/ProgressRing';
import AddVisitSheet from '@/components/field/AddVisitSheet';
import NoticesSheet from '@/components/field/NoticesSheet';
import EndDaySheet from '@/components/field/EndDaySheet';
import Celebrate from '@/components/field/Celebrate';
import { directionsLink } from '@/lib/cloud/field/geo';
import { dayLabel, shortAddress, greeting, firstName, timeIST, clock, formatMinutes, formatDistance, formatEnteredKm, formatRupees, placeTypeOf, outcomeLabel } from '@/components/field/fmt';

function useTick(on) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!on) return undefined;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [on]);
    return now;
}

function StopPill({ v, isNext, now }) {
    if (v.status === 'in_progress') return <span className="vbf-pill vbf-pill--live">● At now · {clock(v.checkIn?.at, now)}</span>;
    if (v.status === 'completed') return <span className="vbf-pill vbf-pill--done">✓ Done · {formatMinutes(v.onSiteMin)}</span>;
    if (v.status === 'skipped') return <span className="vbf-pill vbf-pill--skipped">Skipped</span>;
    return isNext ? <span className="vbf-pill vbf-pill--info">Next stop</span> : <span className="vbf-pill">Planned</span>;
}

export default function FieldToday() {
    const { me, refreshKey, refresh } = useField();
    const userId = me?.user?.id || '';
    // The plan kept on the phone shows at once; the server's answer replaces it.
    const [data, setData] = useState(() => cachedDay(userId));
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');
    const [sheet, setSheet] = useState(null); // 'add' | 'notices' | 'end' | 'km'
    const [ended, setEnded] = useState(null);
    const shown = useRef(data);
    useEffect(() => { shown.current = data; }, [data]);

    const load = useCallback(async () => {
        const r = await api('/api/cloud/field/today');
        if (!r.ok) {
            // With a plan on screen, no signal is not an error worth a full page.
            if (!shown.current) setError(r.data?.error || 'Could not load today.');
            return;
        }
        const before = shown.current;
        if (before && before.date === r.data.date) {
            const known = new Set((before.visits || []).map(v => v._id));
            const added = (r.data.visits || []).filter(v => !known.has(v._id) && v.planned);
            if (added.length) {
                toast(added.length === 1 ? `New visit added: ${added[0].place?.name}` : `${added.length} new visits added by the office`, { icon: '🗺', duration: 5000 });
            }
        }
        setData(r.data);
        setError('');
        saveDay(userId, r.data);
    }, [userId]);

    useEffect(() => { load(); }, [load, refreshKey]);
    useEffect(() => {
        const onVisible = () => { if (!document.hidden) load(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [load]);

    const live = data?.visits?.find(v => v.status === 'in_progress') || null;
    const now = useTick(!!live);

    async function startDay() {
        setBusy('start');
        const loc = await getFix();
        if (loc.error) toast(`${loc.message} Your day starts without it.`, { icon: '📍', duration: 6000 });
        const r = await sendOrQueue({ path: '/api/cloud/field/day/start', body: { fix: loc.fix || null }, label: 'Start my day' });
        setBusy('');
        if (r.queued) { toast('No signal. Your start is saved on the phone and will be sent.', { icon: '📶' }); return; }
        if (!r.ok) { toast.error(r.data?.error || 'Could not start the day.'); return; }
        navigator.vibrate?.(40);
        toast.success(`Day started at ${timeIST(r.data.day?.start?.at)}. Have a great day! 💪`);
        load();
    }

    /** The km of a day already ended, added or put right. Needs signal: nothing is lost if it fails, the sheet stays. */
    async function saveKm(travelled) {
        setBusy('km');
        const r = await api('/api/cloud/field/day/end', { method: 'POST', body: travelled });
        setBusy('');
        if (!r.ok) { toast.error(r.offline ? 'No signal. Try again when you have it.' : r.data?.error || 'Could not save the km.'); return; }
        setSheet(null);
        toast.success('Saved.');
        load();
    }

    async function endDay(travelled) {
        setBusy('end');
        const loc = await getFix();
        const r = await sendOrQueue({ path: '/api/cloud/field/day/end', body: { fix: loc.fix || null, ...travelled }, label: 'End my day' });
        setBusy('');
        setSheet(null);
        if (r.queued) { toast('No signal. Your day end is saved on the phone and will be sent.', { icon: '📶' }); return; }
        if (!r.ok) { toast.error(r.data?.error || 'Could not end the day.'); return; }
        navigator.vibrate?.([40, 60, 40]);
        setEnded(r.data.summary || null);
        load();
        refresh();
    }

    if (error) return <div className="vbf-empty"><span className="vbf-empty__icon" aria-hidden="true">⚠️</span><p>{error}</p><button type="button" className="vbf-btn vbf-btn--primary" onClick={load}>Try again</button></div>;
    if (!data) return <div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>;

    const s = data.summary;
    const started = !!data.day?.start?.at;
    const finished = !!data.day?.end?.at;
    const visits = data.visits || [];
    const total = visits.length;
    const firstPlanned = visits.find(v => v.status === 'planned');
    const allDone = total > 0 && visits.every(v => v.status === 'completed' || v.status === 'skipped');

    let message;
    if (finished) message = 'Day ended. Well done!';
    else if (!total) message = 'Nothing planned yet. Add a visit with + Visit.';
    else if (!started) message = `${total} visit${total === 1 ? '' : 's'} planned today. Tap Start my day when you head out.`;
    else if (live) message = `You’re at ${live.place?.name}.`;
    else if (allDone) message = 'All visits done! Great work today. 🎉';
    else message = `${s.pending} to go. Next: ${firstPlanned?.place?.name || ''}`;

    return (
        <>
            <section className="vbf-hero" aria-label="Today">
                <div className="vbf-hero__top">
                    <div>
                        <h1 className="vbf-hero__greet">{greeting()}, {firstName(me?.employee?.name)}</h1>
                        <p className="vbf-hero__date">{dayLabel(data.date, { long: true })}</p>
                    </div>
                    <button type="button" className="vbf-icon-btn" onClick={() => setSheet('notices')} aria-label={data.unread ? `Notices, ${data.unread} new` : 'Notices'}>
                        <Bell size={20} aria-hidden="true" />
                        {data.unread > 0 && <span className="vbf-badge">{data.unread}</span>}
                    </button>
                </div>
                <div className="vbf-hero__body">
                    <ProgressRing done={s.done} total={total} />
                    <p className="vbf-hero__msg">{message}</p>
                </div>
                {started && (
                    <div className="vbf-stats">
                        <span className="vbf-stat">🕘 Started {timeIST(data.day.start.at)}</span>
                        <span className="vbf-stat">⏱ {formatMinutes(s.onSiteMin)} on site</span>
                        <span className="vbf-stat" title="Straight-line distance between your check-ins">🛣 {formatDistance(s.km)} · {formatMinutes(s.travelMin)}</span>
                        {s.ordersValue > 0 && <span className="vbf-stat">🧾 {formatRupees(s.ordersValue)}</span>}
                    </div>
                )}
                {!started && !finished && (
                    <button type="button" className="vbf-btn vbf-btn--lg vbf-btn--block vbf-btn--start vbf-btn--on-dark" onClick={startDay} disabled={busy === 'start'}>
                        {busy === 'start' ? 'Finding you…' : '☀️ Start my day'}
                    </button>
                )}
            </section>

            {live && (
                <Link href={`/cloud/field/visit/${live._id}`} className="vbf-live">
                    <span className="vbf-live__dot" aria-hidden="true" />
                    <span className="vbf-live__text">At {live.place?.name}</span>
                    <span className="vbf-live__clock">{clock(live.checkIn?.at, now)}</span>
                </Link>
            )}

            <div className="vbf-section-head">
                <h2 className="vbf-section-title">Today&apos;s visits</h2>
                <div className="vbf-section-head__actions">
                    {total > 0 && <Link href="/cloud/field/map" className="vbf-btn vbf-btn--sm"><MapIcon size={16} aria-hidden="true" /> Map</Link>}
                    <button type="button" className="vbf-btn vbf-btn--sm" onClick={() => setSheet('add')}><Plus size={16} aria-hidden="true" /> Visit</button>
                </div>
            </div>

            {total === 0 ? (
                <div className="vbf-card vbf-empty">
                    <span className="vbf-empty__icon" aria-hidden="true">🗺️</span>
                    <p>The office hasn&apos;t planned any visits for you today. You can add one yourself.</p>
                </div>
            ) : (
                <ol className="vbf-stops">
                    {visits.map((v, i) => {
                        const type = placeTypeOf(v.place?.type);
                        const cls = v.status === 'in_progress' ? ' is-live' : v.status === 'completed' ? ' is-done' : v.status === 'skipped' ? ' is-skipped' : '';
                        const nav = v.status === 'planned' ? directionsLink(v.place) : '';
                        return (
                            <li key={v._id} className={`vbf-stop${cls}`}>
                                <span className="vbf-stop__num" aria-hidden="true">{v.status === 'completed' ? '✓' : i + 1}</span>
                                <div className="vbf-stop__body">
                                    <Link href={`/cloud/field/visit/${v._id}`} className="vbf-stop__link">
                                        <span className="vbf-stop__name">{type.icon} {v.place?.name}</span>
                                    </Link>
                                    <span className="vbf-stop__meta">{[type.label, v.place?.area].filter(Boolean).join(' · ')}{v.planned ? '' : ' · added by you'}</span>
                                    {v.status === 'planned' && v.lastVisit && (
                                        <span className="vbf-stop__last">🕘 Last visit {dayLabel(v.lastVisit.date)}{v.lastVisit.outcome ? `: ${outcomeLabel(v.lastVisit.outcome)}` : ''}{v.lastVisit.notes ? ` · ${v.lastVisit.notes}` : ''}</span>
                                    )}
                                    {v.followUp?.date && <span className="vbf-stop__follow">📅 Follow-up from your visit on {dayLabel(v.followUp.date)}</span>}
                                    {v.place?.address && v.status !== 'completed' && <span className="vbf-stop__addr">📍 {shortAddress(v.place.address)}</span>}
                                    {v.purpose && v.status === 'planned' && <span className="vbf-stop__purpose">📝 {v.purpose}</span>}
                                    {v.status === 'completed' && v.outcome && <span className="vbf-stop__meta">{outcomeLabel(v.outcome)} · {timeIST(v.checkIn?.at)} to {timeIST(v.checkOut?.at)}</span>}
                                    {v.status === 'skipped' && v.skipReason && <span className="vbf-stop__meta">{v.skipReason}</span>}
                                    <div className="vbf-stop__foot">
                                        <StopPill v={v} isNext={!live && v._id === firstPlanned?._id} now={now} />
                                        {v.status === 'planned' && v.place?.phone && (
                                            <a className="vbf-nav-link" href={`tel:${v.place.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${v.place?.name}`}>
                                                <Phone size={14} aria-hidden="true" /> Call
                                            </a>
                                        )}
                                        {nav && (
                                            <a className="vbf-nav-link" href={nav} target="_blank" rel="noopener noreferrer">
                                                <Navigation size={14} aria-hidden="true" /> Navigate
                                            </a>
                                        )}
                                        {(v.mapPin || v.place?.pin) && (v.status === 'planned' || v.status === 'in_progress') && (
                                            <Link className="vbf-nav-link" href={`/cloud/field/map?stop=${v._id}`} aria-label={`${v.place?.name} on the map`}>
                                                <MapIcon size={14} aria-hidden="true" /> Map
                                            </Link>
                                        )}
                                    </div>
                                </div>
                            </li>
                        );
                    })}
                </ol>
            )}

            {started && !finished && (
                <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setSheet('end')}>🌇 End my day</button>
            )}
            {finished && (
                <div className="vbf-card vbf-dayend">
                    <span className="vbf-dayend__trophy" aria-hidden="true">🏆</span>
                    <p className="vbf-dayend__title">Day ended at {timeIST(data.day.end.at)}</p>
                    <p className="vbf-muted">{s.done} visit{s.done === 1 ? '' : 's'} done · {formatMinutes(s.onSiteMin)} on site · {formatEnteredKm(s.enteredKm) || formatDistance(s.km)} travelled</p>
                    {s.enteredNote && <p className="vbf-muted">“{s.enteredNote}”</p>}
                    <button type="button" className="vbf-btn vbf-btn--quiet" onClick={() => setSheet('km')}>{formatEnteredKm(s.enteredKm) || s.enteredNote ? 'Change today’s km' : 'Add today’s km'}</button>
                    <p className="vbf-muted">Going on to one more place? Check in there and your day opens again.</p>
                </div>
            )}

            {sheet === 'add' && <AddVisitSheet onClose={() => setSheet(null)} />}
            {sheet === 'notices' && <NoticesSheet onClose={() => setSheet(null)} onRead={load} />}
            {(sheet === 'end' || sheet === 'km') && (
                <EndDaySheet
                    ending={sheet === 'end'} summary={s} livePlace={live?.place?.name || ''} busy={busy === sheet}
                    onSubmit={sheet === 'end' ? endDay : saveKm} onClose={() => setSheet(null)}
                />
            )}
            {ended && (
                <Celebrate stamp="Day done" title={`${ended.done} visit${ended.done === 1 ? '' : 's'} today`} sub={`${formatMinutes(ended.onSiteMin)} with customers · ${formatEnteredKm(ended.enteredKm) || formatDistance(ended.km)} on the road`}>
                    <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--on-dark" onClick={() => setEnded(null)}>Close</button>
                </Celebrate>
            )}
        </>
    );
}
