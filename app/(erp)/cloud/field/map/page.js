'use client';
/**
 * Map: today's stops on a map, opened from Today. Not a tab of its own; the
 * list on Today stays the main view, and this is where the rep sees the day
 * laid out, finds which stop is nearest, and goes on to check in.
 *
 * "You are here" follows the phone while this screen is open (watchFix), to
 * draw the dot and sort the stops by distance. It starts by itself only when
 * the phone already allows location for the app; otherwise it waits for the
 * rep's tap. The position stays on the phone: nothing here sends it.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ChevronLeft, LocateFixed, Maximize2, Navigation, Phone, X } from 'lucide-react';
import { useField } from '@/components/field/FieldShell';
import { api } from '@/components/field/api';
import { cachedDay, saveDay } from '@/components/field/cache';
import { watchFix, locationPermission, describeAccuracy } from '@/components/field/location';
import FieldMap from '@/components/field/FieldMap';
import { directionsLink, haversineM, offsiteCheck, GEOFENCE_M } from '@/lib/cloud/field/geo';
import { dayLabel, shortAddress, formatDistance, placeTypeOf, outcomeLabel, timeIST } from '@/components/field/fmt';

const PENDING = new Set(['planned', 'in_progress']);
const HERE_MAX_ACCURACY_M = 150;
const away = (m) => formatDistance(m / 1000);

function StatusPill({ s }) {
    if (s.status === 'in_progress') return <span className="vbf-pill vbf-pill--live">● Checked in</span>;
    if (s.status === 'completed') return <span className="vbf-pill vbf-pill--done">✓ Done</span>;
    if (s.status === 'skipped') return <span className="vbf-pill vbf-pill--skipped">Skipped</span>;
    return <span className="vbf-pill vbf-pill--info">To visit</span>;
}

function StopActions({ s, today }) {
    const nav = s.status === 'planned' ? directionsLink({ ...s.place, pin: s.pin || s.place?.pin }) : '';
    return (
        <div className="vbf-row">
            {s.status === 'planned' && today && (
                <Link href={`/cloud/field/visit/${s._id}`} className="vbf-btn vbf-btn--primary">📍 Check in</Link>
            )}
            {(s.status !== 'planned' || !today) && (
                <Link href={`/cloud/field/visit/${s._id}`} className="vbf-btn vbf-btn--primary">Open visit</Link>
            )}
            {nav && <a className="vbf-btn" href={nav} target="_blank" rel="noopener noreferrer"><Navigation size={18} aria-hidden="true" /> Navigate</a>}
            {s.status === 'planned' && s.place?.phone && (
                <a className="vbf-btn" href={`tel:${s.place.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${s.name}`}><Phone size={18} aria-hidden="true" /> Call</a>
            )}
        </div>
    );
}

// useSearchParams() needs a Suspense boundary to build. Read from the router,
// not window.location: on a link from Today the new screen renders before
// the address bar has changed, and ?stop= would be missed.
export default function FieldMapPage() {
    return <Suspense fallback={<div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>}><FieldMapScreen /></Suspense>;
}

function FieldMapScreen() {
    const { me, refreshKey } = useField();
    const userId = me?.user?.id || '';
    const [data, setData] = useState(() => cachedDay(userId));
    const [error, setError] = useState('');
    const asked = useSearchParams().get('stop');
    const [selectedId, setSelectedId] = useState(asked);
    const [loc, setLoc] = useState({ status: 'off', fix: null, message: '' });
    const stopWatch = useRef(null);
    const mapApi = useRef(null);
    const cardRef = useRef(null);

    useEffect(() => {
        let gone = false;
        (async () => {
            const r = await api('/api/cloud/field/today');
            if (gone) return;
            if (!r.ok) { setError(r.data?.error || 'Could not load today.'); return; }
            setData(r.data);
            setError('');
            saveDay(userId, r.data);
        })();
        return () => { gone = true; };
    }, [userId, refreshKey]);

    function startWatching() {
        if (stopWatch.current) return;
        setLoc(l => ({ ...l, status: 'finding', message: '' }));
        stopWatch.current = watchFix(
            fix => setLoc({ status: 'on', fix, message: '' }),
            err => {
                stopWatch.current?.();
                stopWatch.current = null;
                setLoc(l => ({ status: l.fix ? 'on' : 'error', fix: l.fix, message: err.message }));
            },
        );
    }

    // Starts by itself only where the phone already allows it; stops on leaving.
    useEffect(() => {
        let gone = false;
        locationPermission().then(state => { if (!gone && state === 'granted') startWatching(); });
        return () => { gone = true; stopWatch.current?.(); stopWatch.current = null; };
    }, []);  

    const stops = useMemo(() => (data?.visits || []).map((v, i) => ({
        _id: v._id,
        n: i + 1,
        name: v.place?.name || 'Visit',
        status: v.status,
        place: v.place || {},
        purpose: v.purpose || '',
        outcome: v.outcome || '',
        checkIn: v.checkIn || null,
        checkOut: v.checkOut || null,
        pin: v.mapPin || v.place?.pin || null,
    })), [data]);

    const fix = loc.fix;
    const withDistance = useMemo(() => stops.map(s => ({ ...s, distM: fix && s.pin ? haversineM(fix, s.pin) : null })), [stops, fix]);
    const pending = withDistance.filter(s => PENDING.has(s.status));
    const ordered = fix
        ? [...pending.filter(s => s.distM !== null).sort((a, b) => a.distM - b.distM), ...pending.filter(s => s.distM === null)]
        : pending;
    const finished = withDistance.filter(s => !PENDING.has(s.status));
    const unpinned = stops.filter(s => !s.pin);
    // A planned stop he is standing at (inside the check-in circle, after
    // allowing for the GPS's accuracy): offered for check-in straight away.
    // Not on a rough fix: a 400 m circle would put him "at" the wrong place.
    const here = fix && fix.accuracy <= HERE_MAX_ACCURACY_M
        ? ordered.find(s => s.status === 'planned' && s.pin && !offsiteCheck(fix, s.pin, GEOFENCE_M).offsite) || null
        : null;
    const selected = withDistance.find(s => s._id === selectedId) || null;

    function select(id) {
        setSelectedId(id);
        requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    }

    if (error && !data) return <div className="vbf-empty"><span className="vbf-empty__icon" aria-hidden="true">⚠️</span><p>{error}</p></div>;
    if (!data) return <div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>;

    const today = data.isToday !== false;

    return (
        <>
            <div className="vbf-maphead">
                <Link href="/cloud/field" className="vbf-back"><ChevronLeft size={20} aria-hidden="true" /> Today</Link>
                <div className="vbf-maphead__title">
                    <h1 className="vbf-section-title">Map of your visits</h1>
                    <p className="vbf-muted">{dayLabel(data.date, { long: true })} · {stops.length} stop{stops.length === 1 ? '' : 's'}, {pending.length} to go</p>
                </div>
            </div>

            <div className="vbf-mapwrap">
                <FieldMap stops={stops} me={fix} selectedId={selectedId} onSelect={select} handle={mapApi} />
                <div className="vbf-mapbtns">
                    <button type="button" className="vbf-mapbtn" onClick={() => mapApi.current?.showAll()} aria-label="Show all stops">
                        <Maximize2 size={20} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className={`vbf-mapbtn${loc.status === 'on' ? ' is-active' : ''}`}
                        onClick={() => (fix ? mapApi.current?.showMe() : startWatching())}
                        aria-label={fix ? 'Go to where I am' : 'Show where I am'}
                    >
                        <LocateFixed size={20} aria-hidden="true" />
                    </button>
                </div>
                <div className="vbf-maplegend" aria-hidden="true">
                    <span><i className="vbf-dot vbf-dot--planned" /> To visit</span>
                    <span><i className="vbf-dot vbf-dot--in_progress" /> Checked in</span>
                    <span><i className="vbf-dot vbf-dot--completed" /> Done</span>
                    {fix && <span><i className="vbf-dot vbf-dot--me" /> You</span>}
                </div>
            </div>

            {loc.status !== 'on' && (
                <div className="vbf-card vbf-locate">
                    {loc.status === 'finding' ? (
                        <p className="vbf-muted" role="status">📡 Finding where you are…</p>
                    ) : (
                        <>
                            <p>{loc.status === 'error' ? loc.message : 'See where you are and which stop is nearest.'}</p>
                            <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" onClick={startWatching}>📍 Show where I am</button>
                        </>
                    )}
                </div>
            )}

            {here && (
                <div className="vbf-card vbf-here" role="status">
                    <p className="vbf-here__title">📍 You’re at {here.name}</p>
                    <p className="vbf-muted">{away(here.distM)} from its pin{fix?.accuracy ? `, GPS ${describeAccuracy(fix.accuracy)}` : ''}.</p>
                    {today && <Link href={`/cloud/field/visit/${here._id}`} className="vbf-btn vbf-btn--success vbf-btn--block">Check in here</Link>}
                </div>
            )}

            {selected && (
                <section ref={cardRef} className="vbf-card vbf-mapcard" aria-label={`Stop ${selected.n}, ${selected.name}`}>
                    <div className="vbf-mapcard__head">
                        <span className={`vbf-pin vbf-pin--${selected.status} vbf-pin--inline`} aria-hidden="true">{selected.status === 'completed' ? '✓' : selected.n}</span>
                        <div className="vbf-mapcard__name">
                            <h2>{placeTypeOf(selected.place.type).icon} {selected.name}</h2>
                            <p className="vbf-muted">{[placeTypeOf(selected.place.type).label, selected.place.area].filter(Boolean).join(' · ')}</p>
                        </div>
                        <button type="button" className="vbf-icon-btn vbf-icon-btn--plain" onClick={() => setSelectedId(null)} aria-label="Close"><X size={20} aria-hidden="true" /></button>
                    </div>
                    <div className="vbf-mapcard__facts">
                        <StatusPill s={selected} />
                        {selected.distM !== null && <span className="vbf-pill">{away(selected.distM)} from you</span>}
                        {!selected.pin && <span className="vbf-pill vbf-pill--warn">No pin yet</span>}
                    </div>
                    {selected.place.address && selected.status === 'planned' && <p className="vbf-stop__addr">📍 {shortAddress(selected.place.address)}</p>}
                    {selected.purpose && selected.status === 'planned' && <p className="vbf-stop__purpose">📝 {selected.purpose}</p>}
                    {selected.pin?.approx && selected.status === 'planned' && (
                        <p className="vbf-muted">Pin taken from a public map, so it may be a little off. Navigate finds the place by its name, and your check-in sets the exact spot.</p>
                    )}
                    {selected.status === 'completed' && <p className="vbf-muted">{outcomeLabel(selected.outcome) || 'Done'} · {timeIST(selected.checkIn?.at)} to {timeIST(selected.checkOut?.at)}</p>}
                    <StopActions s={selected} today={today} />
                </section>
            )}

            <section aria-labelledby="vbf-near-title">
                <h2 id="vbf-near-title" className="vbf-section-title">{fix ? 'Nearest first' : 'Still to visit'}</h2>
                {pending.length === 0 ? (
                    <div className="vbf-card vbf-empty"><p>{stops.length ? 'All of today’s visits are done. 🎉' : 'No visits planned for today.'}</p></div>
                ) : (
                    <ol className="vbf-nearlist">
                        {ordered.map(s => (
                            <li key={s._id}>
                                <button type="button" className={`vbf-near${s._id === selectedId ? ' is-active' : ''}`} onClick={() => select(s._id)} aria-pressed={s._id === selectedId}>
                                    <span className={`vbf-pin vbf-pin--${s.status} vbf-pin--inline`} aria-hidden="true">{s.n}</span>
                                    <span className="vbf-near__body">
                                        <span className="vbf-near__name">{s.name}</span>
                                        <span className="vbf-near__meta">{[s.place.area, s.status === 'in_progress' ? 'checked in' : ''].filter(Boolean).join(' · ') || placeTypeOf(s.place.type).label}</span>
                                    </span>
                                    <span className="vbf-near__dist">{s.distM !== null ? away(s.distM) : (s.pin ? '' : 'No pin')}</span>
                                </button>
                            </li>
                        ))}
                    </ol>
                )}
                {finished.length > 0 && (
                    <p className="vbf-muted vbf-near__done">✓ {finished.filter(s => s.status === 'completed').length} done{finished.some(s => s.status === 'skipped') ? `, ${finished.filter(s => s.status === 'skipped').length} skipped` : ''}: {finished.map(s => s.name).join(', ')}</p>
                )}
                {unpinned.length > 0 && (
                    <p className="vbf-muted">📌 Not on the map yet: {unpinned.map(s => s.name).join(', ')}. Each gets its pin when you check in there.</p>
                )}
                {fix && <p className="vbf-muted vbf-map__privacy">Distances are straight-line. Your position is shown on this phone only; it is not sent to the office.</p>}
            </section>
        </>
    );
}
