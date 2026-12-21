'use client';
/**
 * Map: the rep's day on a map. Numbered pins (green tick done, live ring
 * checked in, purple still to go, grey skipped), the blue dot where the rep
 * was last seen (the latest check-in or check-out: the app records the
 * position only at those taps, never in between), and a dashed line through
 * the places in the order they were reached. Tap a pin for its card.
 */
import { Suspense, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Maximize, LocateFixed, Phone, Navigation, X } from 'lucide-react';
import FieldMap from '@/components/field/FieldMap';
import { useMobile } from '@/components/mobile/MobileShell';
import { DateBar, RepPicker, StatusPill, whereNow, pickEntry } from '@/components/mobile/parts';
import { istDayKey, directionsLink } from '@/lib/cloud/field/geo';
import { timeIST, formatMinutes, placeTypeOf, outcomeLabel, shortAddress } from '@/components/field/fmt';

const telOf = (p) => String(p || '').replace(/[^\d+]/g, '');
const ok = (f) => f && Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng));

/**
 * Where a stop's pin goes: the place's own pin, except one read off a public
 * map that a check-in has since put right (the check-in is where it is).
 */
function pinFor(v) {
    const pin = v.place?.pin;
    if (pin && !pin.approx) return pin;
    if (v.checkIn && !v.checkIn.offsite && ok(v.checkIn.fix)) return { lat: Number(v.checkIn.fix.lat), lng: Number(v.checkIn.fix.lng) };
    return pin || null;
}

/** The latest position the day recorded, and when: check-ins, check-outs, start and end of day. */
function lastSeen(entry) {
    const marks = [];
    const add = (at, fix, what) => { if (at && ok(fix)) marks.push({ at: new Date(at), fix, what }); };
    add(entry.day?.start?.at, entry.day?.start?.fix, 'started the day');
    add(entry.day?.end?.at, entry.day?.end?.fix, 'ended the day');
    for (const v of entry.visits) {
        add(v.checkIn?.at, v.checkIn?.fix, `checked in at ${v.place?.name}`);
        add(v.checkOut?.at, v.checkOut?.fix, `checked out of ${v.place?.name}`);
    }
    marks.sort((a, b) => a.at - b.at);
    return { last: marks[marks.length - 1] || null, trail: marks.map(m => [Number(m.fix.lat), Number(m.fix.lng)]) };
}

export default function MobileMapPage() {
    return <Suspense fallback={<div className="vbm-skeleton" aria-busy="true"><div /></div>}><MapScreen /></Suspense>;
}

function MapScreen() {
    const { board, date } = useMobile();
    const params = useSearchParams();
    const [repId, setRepId] = useState(null);
    const [selectedId, setSelectedId] = useState(() => params.get('stop'));
    const handle = useRef(null);
    const isToday = date === istDayKey();
    const entry = pickEntry(board.data, repId);

    const stops = useMemo(() => (entry?.visits || []).map((v, i) => ({
        _id: v._id, n: i + 1, name: v.place?.name || '', status: v.status, pin: pinFor(v), v,
    })), [entry]);
    const seen = useMemo(() => (entry ? lastSeen(entry) : { last: null, trail: [] }), [entry]);
    const me = seen.last ? { lat: Number(seen.last.fix.lat), lng: Number(seen.last.fix.lng), accuracy: Number(seen.last.fix.accuracy) || 30 } : null;
    const meLabel = seen.last ? `${entry.rep.name} ${seen.last.what} at ${timeIST(seen.last.at)}` : '';
    const selected = stops.find(s => s._id === selectedId) || null;
    const unpinned = stops.filter(s => !s.pin);
    const w = entry ? whereNow(entry, isToday, date > istDayKey()) : null;

    return (
        <>
            <header className="vbm-top">
                <div>
                    <p className="vbm-top__brand">VelBiz · Map</p>
                    <h1 className="vbm-top__title">{entry ? `${entry.rep.name.split(/\s+/)[0]}'s route` : 'Route'}</h1>
                </div>
                {board.at && <p className="vbm-top__updated">{isToday ? 'Live · ' : ''}updated {timeIST(board.at)}</p>}
            </header>
            <DateBar />
            {entry && <RepPicker entries={board.data.board} repId={entry.rep.employeeId} onPick={(id) => { setRepId(id); setSelectedId(null); }} />}
            {w && <p className="vbm-mapnow"><span aria-hidden="true">{w.icon}</span> <strong>{w.title}</strong> <span className="vbf-muted">{w.sub}</span></p>}

            <div className="vbf-mapwrap vbm-mapwrap">
                {entry ? (
                    <FieldMap key={`${date}-${entry.rep.employeeId}`} stops={stops} me={me} meLabel={meLabel} trail={seen.trail} selectedId={selectedId} onSelect={setSelectedId} handle={handle} />
                ) : <div className="vbf-map vbm-map-empty">{board.data ? 'No field rep yet.' : 'Loading the map…'}</div>}
                <div className="vbf-mapbtns">
                    <button type="button" className="vbf-mapbtn" onClick={() => handle.current?.showAll()} aria-label="Show every stop"><Maximize size={20} aria-hidden="true" /></button>
                    {me && <button type="button" className="vbf-mapbtn" onClick={() => handle.current?.showMe()} aria-label="Show where the rep was last seen"><LocateFixed size={20} aria-hidden="true" /></button>}
                </div>
                <div className="vbf-maplegend" aria-hidden="true">
                    <span><i className="vbf-dot vbf-dot--completed" /> Done</span>
                    <span><i className="vbf-dot vbf-dot--in_progress" /> Checked in</span>
                    <span><i className="vbf-dot vbf-dot--planned" /> To visit</span>
                    <span><i className="vbf-dot vbm-dot--skipped" /> Skipped</span>
                    {me && <span><i className="vbf-dot vbf-dot--me" /> Last seen</span>}
                </div>
            </div>
            {me && <p className="vbm-small">The blue dot is where {entry.rep.name.split(/\s+/)[0]} last checked in or out ({timeIST(seen.last.at)}). The app records a position only at those taps, never in between.</p>}

            {selected && (
                <section className="vbf-card vbf-mapcard" aria-label={`Stop ${selected.n}, ${selected.name}`}>
                    <div className="vbf-mapcard__head">
                        <span className={`vbf-pin vbf-pin--${selected.status} vbf-pin--inline`} aria-hidden="true">{selected.status === 'completed' ? '✓' : selected.n}</span>
                        <div className="vbf-mapcard__name">
                            <h2>{placeTypeOf(selected.v.place?.type).icon} {selected.name}</h2>
                            <p className="vbf-muted">{[placeTypeOf(selected.v.place?.type).label, selected.v.place?.area].filter(Boolean).join(' · ')}</p>
                        </div>
                        <button type="button" className="vbf-icon-btn vbf-icon-btn--plain" onClick={() => setSelectedId(null)} aria-label="Close"><X size={20} aria-hidden="true" /></button>
                    </div>
                    <div className="vbf-mapcard__facts"><StatusPill v={selected.v} />{selected.v.outcome && <span className="vbf-pill">{outcomeLabel(selected.v.outcome)}</span>}</div>
                    {selected.v.status === 'completed' && <p className="vbf-muted">{timeIST(selected.v.checkIn?.at)} to {timeIST(selected.v.checkOut?.at)} · {formatMinutes(selected.v.onSiteMin)} on site</p>}
                    {selected.v.status === 'in_progress' && <p className="vbf-muted">Checked in at {timeIST(selected.v.checkIn?.at)}</p>}
                    {selected.v.notes && <p className="vbm-clamp">{selected.v.notes}</p>}
                    {selected.v.place?.address && <p className="vbf-stop__addr">📍 {shortAddress(selected.v.place.address)}</p>}
                    {selected.v.purpose && selected.v.status === 'planned' && <p className="vbf-stop__purpose">📝 {selected.v.purpose}</p>}
                    <div className="vbf-row">
                        <Link className="vbf-btn vbf-btn--sm vbf-btn--primary" href="/cloud/mobile">Full details</Link>
                        <a className="vbf-btn vbf-btn--sm" href={directionsLink(selected.v.place)} target="_blank" rel="noopener noreferrer"><Navigation size={15} aria-hidden="true" /> Directions</a>
                        {selected.v.place?.phone && <a className="vbf-btn vbf-btn--sm" href={`tel:${telOf(selected.v.place.phone)}`}><Phone size={15} aria-hidden="true" /> Call</a>}
                    </div>
                </section>
            )}

            {stops.length > 0 && (
                <section aria-labelledby="vbm-order-title">
                    <h2 id="vbm-order-title" className="vbf-section-title">In order</h2>
                    <ul className="vbf-nearlist">
                        {stops.map(s => (
                            <li key={s._id}>
                                <button type="button" className={`vbf-near${s._id === selectedId ? ' is-active' : ''}`} onClick={() => { setSelectedId(s._id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                                    <span className={`vbf-pin vbf-pin--${s.status} vbf-pin--inline`} aria-hidden="true">{s.status === 'completed' ? '✓' : s.n}</span>
                                    <span className="vbf-near__body">
                                        <span className="vbf-near__name">{s.name}</span>
                                        <span className="vbf-near__meta">{s.status === 'completed' ? `${timeIST(s.v.checkIn?.at)} to ${timeIST(s.v.checkOut?.at)}` : s.status === 'in_progress' ? `Here since ${timeIST(s.v.checkIn?.at)}` : s.status === 'skipped' ? 'Skipped' : (s.v.place?.area || 'To visit')}</span>
                                    </span>
                                    <span className="vbf-near__dist">{s.pin ? '' : 'No pin'}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {unpinned.length > 0 && <p className="vbm-small">📌 Not on the map yet: {unpinned.map(s => s.name).join(', ')}. Each gets its pin at the first check-in there.</p>}
                </section>
            )}
        </>
    );
}
