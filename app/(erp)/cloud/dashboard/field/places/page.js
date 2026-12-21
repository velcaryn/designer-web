'use client';
/**
 * Hospitals & clinics: every customer the field team calls on, as a list or
 * on a map, with how often each has been visited, the first and latest
 * visit and any follow-up still open. A row opens the place's full record.
 * Data: GET /api/cloud/erp/field/book (lib/cloud/field/placeBook.js).
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ChevronRight, Search } from 'lucide-react';
import { PLACE_TYPES, placeTypeOf, outcomeLabel } from '@/lib/cloud/field/constants';
import { dayIST, OUTCOME_META } from '@/components/cloud-app/field/fieldUi';
import '@/components/cloud-app/field/fieldOffice.css';
import '@/components/cloud-app/field/placeBook.css';

const PlaceMap = dynamic(() => import('@/components/cloud-app/field/PlaceMap'), { ssr: false, loading: () => <div className="vpb-map vpb-map--loading">Loading the map…</div> });

const FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'followup', label: 'Follow-up open' },
    { key: 'visited', label: 'Visited' },
    { key: 'never', label: 'Not visited yet' },
    { key: 'nopin', label: 'No pin' },
];

function Outcome({ last }) {
    if (!last) return <span className="vfo-badge vfo-badge--plain">Not visited yet</span>;
    const m = OUTCOME_META[last.outcome] || { icon: '•', tone: 'neutral' };
    return <span className={`vfo-badge vfo-badge--${m.tone}`}><span aria-hidden="true">{m.icon}</span> {outcomeLabel(last.outcome) || 'Visited'}</span>;
}

export default function PlacesPage() {
    const [places, setPlaces] = useState(null);
    const [error, setError] = useState('');
    const [q, setQ] = useState('');
    const [type, setType] = useState('all');
    const [filter, setFilter] = useState('all');
    const [area, setArea] = useState('');
    const [view, setView] = useState('list');
    const [selected, setSelected] = useState(null);

    useEffect(() => {
        fetch('/api/cloud/erp/field/book')
            .then(r => (r.ok ? r.json() : Promise.reject(r)))
            .then(d => setPlaces(d.places || []))
            .catch(() => setError('Could not load the hospitals and clinics. Refresh to try again.'));
    }, []);

    const areas = useMemo(() => [...new Set((places || []).map(p => p.area).filter(Boolean))].sort(), [places]);
    const typeCounts = useMemo(() => {
        const n = {};
        for (const p of places || []) n[p.placeType] = (n[p.placeType] || 0) + 1;
        return n;
    }, [places]);

    const shown = useMemo(() => {
        const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return (places || []).filter(p => {
            if (type !== 'all' && p.placeType !== type) return false;
            if (area && p.area !== area) return false;
            if (filter === 'followup' && !p.followUp) return false;
            if (filter === 'visited' && !p.visits) return false;
            if (filter === 'never' && p.visits) return false;
            if (filter === 'nopin' && p.pin) return false;
            if (words.length) {
                const hay = `${p.name} ${p.area} ${p.address} ${p.phone}`.toLowerCase();
                if (!words.every(w => hay.includes(w))) return false;
            }
            return true;
        });
    }, [places, q, type, area, filter]);

    const filterCount = (key) => (places || []).filter(p => (
        key === 'all' ? true : key === 'followup' ? !!p.followUp : key === 'visited' ? p.visits > 0 : key === 'never' ? !p.visits : !p.pin
    )).length;

    return (
        <div className="vfo vpb">
            <header className="vfo-head">
                <div>
                    <h1 className="vfo-title">Hospitals &amp; clinics</h1>
                    <p className="vpb-sub">
                        {places ? `${places.length} places, ${places.filter(p => p.visits).length} visited, ${places.filter(p => p.followUp).length} with a follow-up open.` : 'Every place the field team calls on, with what each visit recorded.'}
                    </p>
                </div>
                <div className="vfo-seg" role="group" aria-label="View">
                    {[['list', 'List'], ['map', 'Map']].map(([k, label]) => (
                        <button key={k} type="button" className={`vfo-seg__btn${view === k ? ' is-active' : ''}`} aria-pressed={view === k} onClick={() => setView(k)}>{label}</button>
                    ))}
                </div>
            </header>

            <div className="vpb-tools">
                <label className="vpb-search">
                    <Search size={16} aria-hidden="true" />
                    <span className="sr-only">Search</span>
                    <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Name, area, address or phone" />
                </label>
                <select className="vpb-select" value={area} onChange={e => setArea(e.target.value)} aria-label="Area">
                    <option value="">All areas</option>
                    {areas.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
            </div>
            <div className="vpb-chiprows">
                <div className="vfo-chips" role="group" aria-label="Type">
                    <button type="button" className={`vfo-chip${type === 'all' ? ' is-active' : ''}`} aria-pressed={type === 'all'} onClick={() => setType('all')}>All types <span className="vfo-chip__n">{places?.length ?? ''}</span></button>
                    {PLACE_TYPES.filter(t => typeCounts[t.key]).map(t => (
                        <button key={t.key} type="button" className={`vfo-chip${type === t.key ? ' is-active' : ''}`} aria-pressed={type === t.key} onClick={() => setType(t.key)}>
                            <span aria-hidden="true">{t.icon}</span> {t.label}s <span className="vfo-chip__n">{typeCounts[t.key]}</span>
                        </button>
                    ))}
                </div>
                <div className="vfo-chips" role="group" aria-label="Filter">
                    {FILTERS.map(f => (
                        <button key={f.key} type="button" className={`vfo-chip${filter === f.key ? ' is-active' : ''}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                            {f.label} {places && <span className="vfo-chip__n">{filterCount(f.key)}</span>}
                        </button>
                    ))}
                </div>
            </div>

            {error && <p role="alert" className="vpb-error">{error}</p>}
            {!places && !error && <p className="vfo-none">Loading…</p>}

            {places && view === 'map' && (
                <div className="vpb-mapview">
                    <PlaceMap places={shown} selectedId={selected} onSelect={setSelected} />
                    <ol className="vpb-maplist" aria-label="Places on the map">
                        {shown.map(p => (
                            <li key={p._id}>
                                <button type="button" className={`vpb-maprow${selected === p._id ? ' is-active' : ''}`} onClick={() => setSelected(p._id)} disabled={!p.pin} title={p.pin ? '' : 'No pin yet: its first check-in, or a Google Maps link, sets one'}>
                                    <span className="vpb-maprow__name">{p.name}</span>
                                    <span className="vpb-maprow__meta">{p.area || placeTypeOf(p.placeType).label}{p.pin ? '' : ' · no pin'}</span>
                                    <Outcome last={p.lastVisit} />
                                </button>
                            </li>
                        ))}
                    </ol>
                    <p className="vpb-legend">
                        Dot colour is how the latest visit ended; grey is not visited yet; a blue ring means a follow-up is open.
                        {shown.filter(p => !p.pin).length ? ` ${shown.filter(p => !p.pin).length} of these have no pin and are not on the map.` : ''}
                    </p>
                </div>
            )}

            {places && view === 'list' && (
                <div className="vpb-list" role="table" aria-label="Hospitals and clinics">
                    <div className="vpb-row vpb-row--head" role="row">
                        <span role="columnheader">Place</span>
                        <span role="columnheader">Visits</span>
                        <span role="columnheader">First visit</span>
                        <span role="columnheader">Latest visit</span>
                        <span role="columnheader">Next</span>
                        <span aria-hidden="true" />
                    </div>
                    {shown.length === 0 && <p className="vfo-none vpb-empty">No place matches these filters.</p>}
                    {shown.map(p => {
                        const t = placeTypeOf(p.placeType);
                        return (
                            <Link key={p._id} href={`/cloud/dashboard/field/places/${p._id}`} className="vpb-row" role="row">
                                <span role="cell" className="vpb-cell-place">
                                    <span className="vpb-name"><span aria-hidden="true">{t.icon}</span> {p.name}</span>
                                    <span className="vpb-meta">{[p.area, t.label, p.pin ? null : 'no pin'].filter(Boolean).join(' · ')}</span>
                                </span>
                                <span role="cell" className="vpb-cell-n">
                                    <b>{p.visits}</b>{p.skipped ? <span className="vpb-meta"> + {p.skipped} skipped</span> : null}
                                    {p.people ? <span className="vpb-meta vpb-block">{p.people} {p.people === 1 ? 'person' : 'people'} met</span> : null}
                                </span>
                                <span role="cell">
                                    {p.firstVisit ? <>{dayIST(p.firstVisit.date)}{p.firstVisit.by ? <span className="vpb-meta vpb-block">{p.firstVisit.by}</span> : null}</> : <span className="vfo-none">Never</span>}
                                </span>
                                <span role="cell" className="vpb-cell-last">
                                    {p.lastVisit ? <span className="vpb-meta">{dayIST(p.lastVisit.date)}</span> : null}
                                    <Outcome last={p.lastVisit} />
                                </span>
                                <span role="cell">
                                    {p.followUp
                                        ? <span className="vfo-pill vfo-pill--info">📅 Follow-up{p.followUp.due ? ` ${dayIST(p.followUp.due)}` : ', no date'}</span>
                                        : p.nextVisit ? <span className="vfo-pill vfo-pill--neutral">Planned {dayIST(p.nextVisit.date)}</span> : <span className="vfo-none">Nothing planned</span>}
                                    {p.followUp && p.nextVisit ? <span className="vpb-meta vpb-block">Planned {dayIST(p.nextVisit.date)}</span> : null}
                                </span>
                                <ChevronRight size={16} aria-hidden="true" className="vpb-chev" />
                            </Link>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
