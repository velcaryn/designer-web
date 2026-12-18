'use client';
/**
 * Visit Planner: choose a rep and a day, add hospitals and clinics in the
 * order they should be visited, with a note for each, and save. The rep's
 * phone shows the new plan at once and gets a notice. A stop the rep has
 * already started stays where it is; only planned stops can be removed.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Plus, X, Copy } from 'lucide-react';
import { PLACE_TYPES, placeTypeOf, MAX_STOPS_PER_DAY, mergeLinkedPlace } from '@/lib/cloud/field/constants';
import { firstUrl, mapsLinkKind } from '@/lib/cloud/field/mapsLink';
import { todayIST, addDaysKey, dayIST } from '@/components/cloud-app/field/fieldUi';
import '@/components/cloud-app/field/fieldOffice.css';

const STALE_DAYS = 30;
const EMPTY_PLACE = { name: '', placeType: 'hospital', area: '', address: '', phone: '', contactPerson: '' };

function daysSince(dayKey) {
    if (!dayKey) return null;
    return Math.round((new Date(`${todayIST()}T12:00:00Z`) - new Date(`${dayKey}T12:00:00Z`)) / 86400000);
}

function toStops(visits) {
    return (visits || []).map(v => ({
        key: v._id, visitId: v._id, clientId: v.clientId, name: v.place?.name || '', type: v.place?.type, area: v.place?.area || '',
        purpose: v.purpose || '', status: v.status, locked: v.status !== 'planned', planned: v.planned, followUp: v.followUp || null,
    }));
}

const followUpNote = (f) => `Follow-up from the visit on ${dayIST(f.date)}${f.notes ? `: ${f.notes}` : '.'}`.slice(0, 300);

function PlanStop({ stop, index, onPurpose, onRemove }) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stop.key });
    const style = { transform: CSS.Transform.toString(transform), transition };
    const status = stop.status === 'completed' ? '✓ Done' : stop.status === 'in_progress' ? '📍 There now' : stop.status === 'skipped' ? '⏭ Skipped' : '';
    return (
        <li ref={setNodeRef} style={style} className={`vfo-planstop${isDragging ? ' is-dragging' : ''}${stop.locked ? ' is-locked' : ''}`}>
            <button type="button" className="vfo-grip" aria-label={`Move ${stop.name}`} {...attributes} {...listeners}><GripVertical size={18} aria-hidden="true" /></button>
            <span className="vfo-stop__dot" aria-hidden="true">{index + 1}</span>
            <div className="vfo-planstop__body">
                <span className="vfo-place__name">{placeTypeOf(stop.type).icon} {stop.name}{status && <span className="vfo-muted"> · {status}</span>}{stop.planned === false && <span className="vfo-muted"> · added by the rep</span>}</span>
                {stop.followUp?.date && <span className="vfo-followtag">📅 Follow-up from {dayIST(stop.followUp.date)}</span>}
                {stop.locked ? (stop.purpose && <span className="vfo-place__meta">{stop.purpose}</span>) : (
                    <input className="vfo-input vfo-planstop__purpose" value={stop.purpose} maxLength={300} onChange={e => onPurpose(stop.key, e.target.value)} placeholder="Note for the rep: what to do here" aria-label={`Note for ${stop.name}`} />
                )}
            </div>
            {!stop.locked ? (
                <button type="button" className="vfo-btn vfo-btn--sm" onClick={() => onRemove(stop.key)} aria-label={`Remove ${stop.name}`}><X size={14} aria-hidden="true" /></button>
            ) : <span />}
        </li>
    );
}

/** ?date= and ?employeeId= from a link (the board's "Plan visit"), checked; read once, on the client. */
function fromLink(name, ok) {
    if (typeof window === 'undefined') return '';
    const v = new URLSearchParams(window.location.search).get(name) || '';
    return ok(v) ? v : '';
}

export default function FieldPlanner() {
    const [reps, setReps] = useState(null);
    const [employeeId, setEmployeeId] = useState(() => fromLink('employeeId', v => /^[a-f\d]{24}$/i.test(v)));
    const [date, setDate] = useState(() => {
        const asked = fromLink('date', v => /^\d{4}-\d{2}-\d{2}$/.test(v));
        return asked && asked >= todayIST() ? asked : todayIST();
    });
    const [places, setPlaces] = useState([]);
    const [stops, setStops] = useState([]);
    const [followUps, setFollowUps] = useState([]);
    const [dirty, setDirty] = useState(false);
    const [saving, setSaving] = useState(false);
    const [q, setQ] = useState('');
    const [type, setType] = useState('');
    const [area, setArea] = useState('');
    const [stale, setStale] = useState(false);
    const [dialog, setDialog] = useState(null); // 'copy' | 'place'
    const [copyTo, setCopyTo] = useState([]);
    const [newPlace, setNewPlace] = useState(EMPTY_PLACE);
    const [placeLink, setPlaceLink] = useState('');
    const [linkPlace, setLinkPlace] = useState(null); // { pin, url } once a Google Maps link was read
    const [readingLink, setReadingLink] = useState(false);

    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

    useEffect(() => {
        fetch('/api/cloud/erp/field/reps').then(r => r.json()).then(d => {
            const list = d.reps || [];
            setReps(list);
            if (list.length) setEmployeeId(e => (list.some(r => r.employeeId === e) ? e : list[0].employeeId));
        }).catch(() => setReps([]));
        fetch('/api/cloud/erp/field/places').then(r => r.json()).then(d => setPlaces(d.places || [])).catch(() => {});
    }, []);

    const loadPlan = useCallback(async () => {
        if (!employeeId) return;
        const r = await fetch(`/api/cloud/erp/field/plans?employeeId=${employeeId}&date=${date}`, { cache: 'no-store' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { toast.error(d.error || 'Could not load the plan.'); return; }
        setStops(toStops(d.visits));
        setFollowUps(d.followUps || []);
        setDirty(false);
    }, [employeeId, date]);
    useEffect(() => { loadPlan(); }, [loadPlan]);

    const inPlan = useMemo(() => new Set(stops.map(s => s.clientId)), [stops]);
    const areas = useMemo(() => [...new Set(places.map(p => p.area).filter(Boolean))].sort(), [places]);
    const shown = places.filter(p => {
        if (type && p.placeType !== type) return false;
        if (area && p.area !== area) return false;
        if (stale) { const d = daysSince(p.lastVisit); if (d !== null && d < STALE_DAYS) return false; }
        if (q.trim() && !`${p.name} ${p.area} ${p.address}`.toLowerCase().includes(q.trim().toLowerCase())) return false;
        return true;
    });
    const past = date < todayIST();
    const rep = (reps || []).find(r => r.employeeId === employeeId);

    function addStop(p) {
        if (inPlan.has(p._id)) return;
        if (stops.length >= MAX_STOPS_PER_DAY) { toast.error(`A day holds at most ${MAX_STOPS_PER_DAY} visits.`); return; }
        setStops(s => [...s, { key: `new-${p._id}`, clientId: p._id, name: p.name, type: p.placeType, area: p.area, purpose: '', status: 'planned', locked: false, planned: true }]);
        setDirty(true);
    }
    function addFollowUp(f) {
        if (inPlan.has(f.clientId)) return;
        if (stops.length >= MAX_STOPS_PER_DAY) { toast.error(`A day holds at most ${MAX_STOPS_PER_DAY} visits.`); return; }
        setStops(s => [...s, { key: `new-${f.clientId}`, clientId: f.clientId, name: f.name, type: f.type, area: f.area, purpose: followUpNote(f), status: 'planned', locked: false, planned: true, followUpOf: f.visitId, followUp: { date: f.date } }]);
        setDirty(true);
    }
    const setPurpose = (key, purpose) => { setStops(s => s.map(x => (x.key === key ? { ...x, purpose } : x))); setDirty(true); };
    const removeStop = (key) => { setStops(s => s.filter(x => x.key !== key)); setDirty(true); };
    function onDragEnd({ active, over }) {
        if (!over || active.id === over.id) return;
        setStops(s => arrayMove(s, s.findIndex(x => x.key === active.id), s.findIndex(x => x.key === over.id)));
        setDirty(true);
    }

    async function save() {
        setSaving(true);
        try {
            const r = await fetch('/api/cloud/erp/field/plans', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ employeeId, date, stops: stops.map(s => ({ visitId: s.visitId, clientId: s.clientId, purpose: s.purpose, followUpOf: s.followUpOf })) }),
            });
            const d = await r.json();
            if (!r.ok) { toast.error(d.error || 'Not saved.'); return; }
            setStops(toStops(d.visits));
            setFollowUps(f => f.map(x => ({ ...x, inPlan: d.visits.some(v => v.clientId === x.clientId) })));
            setDirty(false);
            toast.success(d.added || d.removed ? `Saved. ${rep?.name || 'The rep'} has been told.` : 'Saved.');
        } catch { toast.error('Network error.'); } finally { setSaving(false); }
    }

    async function copy() {
        const r = await fetch('/api/cloud/erp/field/plans/copy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employeeId, fromDate: date, toDates: copyTo }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { toast.error(d.error || 'Not copied.'); return; }
        toast.success(`Copied: ${d.added} stop${d.added === 1 ? '' : 's'} added over ${d.days} day${d.days === 1 ? '' : 's'}.`);
        setDialog(null); setCopyTo([]);
    }

    function closePlaceDialog() {
        setDialog(null); setNewPlace(EMPTY_PLACE); setPlaceLink(''); setLinkPlace(null);
    }

    // A Google Maps link (the address bar, or Share in the Maps app) fills the form and pins the place.
    async function readPlaceLink(text) {
        const value = String(text || '').trim();
        if (!mapsLinkKind(firstUrl(value))) { toast.error('That is not a Google Maps link.'); return; }
        setReadingLink(true);
        const r = await fetch('/api/cloud/erp/field/places/from-link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: value }) });
        const d = await r.json().catch(() => ({}));
        setReadingLink(false);
        if (!r.ok) { toast.error(d.error || 'Could not read that link.'); return; }
        setNewPlace(p => mergeLinkedPlace(p, d.place));
        setLinkPlace({ pin: Number.isFinite(d.place.lat) && Number.isFinite(d.place.lng) ? { lat: d.place.lat, lng: d.place.lng } : null, url: d.place.url || '' });
    }

    async function createPlace(e) {
        e.preventDefault();
        const body = { ...newPlace, geo: linkPlace?.pin || null, mapsUrl: linkPlace?.url || '' };
        const r = await fetch('/api/cloud/erp/field/places', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        const known = r.status === 409 && d.code === 'same_place' ? places.find(p => p._id === d.existing?._id) : null;
        if (known) {
            if (!past) addStop(known);
            closePlaceDialog();
            toast.success(`${known.name} is already a customer${past ? '' : ': added it to the plan'}.`);
            return;
        }
        if (!r.ok) { toast.error(d.error || 'Not added.'); return; }
        setPlaces(ps => [...ps, d.place].sort((a, b) => a.name.localeCompare(b.name)));
        if (!past) addStop(d.place);
        closePlaceDialog();
        toast.success(`${d.place.name} added${past ? '' : ' to the plan'}.`);
    }

    if (reps && reps.length === 0) {
        return (
            <div className="vfo">
                <h1 className="vfo-title">🧭 Visit planner</h1>
                <div className="vfo-card vfo-empty">
                    <p>No field reps yet. In HR, open an employee, choose <strong>Create login</strong> and pick <strong>Field sales</strong>.</p>
                    <Link className="vfo-btn" href="/cloud/dashboard/erp/hr/employees">Go to HR</Link>
                </div>
            </div>
        );
    }

    const nextDays = Array.from({ length: 14 }, (_, i) => addDaysKey(todayIST(), i)).filter(d => d !== date);

    return (
        <div className="vfo">
            <div className="vfo-head">
                <div>
                    <h1 className="vfo-title">🧭 Visit planner</h1>
                    <p className="vfo-sub">Plan the hospitals and clinics a rep visits each day, in order. Their phone updates as soon as you save.</p>
                </div>
                <div className="vfo-tools">
                    <label className="vfo-field">Rep
                        <select className="vfo-select" value={employeeId} onChange={e => { if (!dirty || window.confirm('Discard the changes you have not saved?')) setEmployeeId(e.target.value); }}>
                            {(reps || []).map(r => <option key={r.employeeId} value={r.employeeId}>{r.name}</option>)}
                        </select>
                    </label>
                    <label className="vfo-field">Day
                        <input className="vfo-input" type="date" value={date} onChange={e => { if (e.target.value && (!dirty || window.confirm('Discard the changes you have not saved?'))) setDate(e.target.value); }} />
                    </label>
                </div>
            </div>

            <div className="vfo-plan">
                <section className="vfo-card" aria-label="Places">
                    <div className="vfo-head" style={{ alignItems: 'center' }}>
                        <h2 className="vfo-card__title">Places ({shown.length})</h2>
                        <button type="button" className="vfo-btn vfo-btn--sm" onClick={() => setDialog('place')}><Plus size={14} aria-hidden="true" /> New place</button>
                    </div>
                    <input className="vfo-input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name or area" aria-label="Search places" />
                    <div className="vfo-tools">
                        <select className="vfo-select" value={type} onChange={e => setType(e.target.value)} aria-label="Type">
                            <option value="">All types</option>
                            {PLACE_TYPES.map(t => <option key={t.key} value={t.key}>{t.icon} {t.label}</option>)}
                        </select>
                        <select className="vfo-select" value={area} onChange={e => setArea(e.target.value)} aria-label="Area">
                            <option value="">All areas</option>
                            {areas.map(a => <option key={a} value={a}>{a}</option>)}
                        </select>
                        <label className="vfo-check"><input type="checkbox" checked={stale} onChange={e => setStale(e.target.checked)} /> Not visited in {STALE_DAYS}+ days</label>
                    </div>
                    <div className="vfo-places">
                        {shown.map(p => {
                            const since = daysSince(p.lastVisit);
                            return (
                                <div key={p._id} className="vfo-place">
                                    <div className="vfo-place__main">
                                        <span className="vfo-place__name">{placeTypeOf(p.placeType).icon} {p.name}</span>
                                        <span className="vfo-place__meta">
                                            {[p.area, since === null ? 'never visited' : since === 0 ? 'visited today' : `visited ${since} day${since === 1 ? '' : 's'} ago`, p.pinned ? '📌 on the map' : '', followUps.some(f => f.clientId === p._id) ? '📅 follow-up needed' : ''].filter(Boolean).join(' · ')}
                                        </span>
                                    </div>
                                    <button type="button" className="vfo-btn vfo-btn--sm" disabled={past || inPlan.has(p._id)} onClick={() => addStop(p)}>{inPlan.has(p._id) ? 'Added' : 'Add'}</button>
                                </div>
                            );
                        })}
                        {shown.length === 0 && <p className="vfo-muted">No places match.</p>}
                    </div>
                </section>

                <section className="vfo-card" aria-label="The day's plan">
                    <div className="vfo-head" style={{ alignItems: 'center' }}>
                        <h2 className="vfo-card__title">{rep?.name || 'Rep'} · {dayIST(date)} ({stops.length})</h2>
                        {dirty && <span className="vfo-dirty">Not saved yet</span>}
                    </div>
                    {past && <p className="vfo-muted">A past day can be looked at, not changed.</p>}
                    {followUps.length > 0 && (
                        <div className="vfo-followups" role="region" aria-label="Follow-ups due">
                            <div className="vfo-followups__head">
                                <h3 className="vfo-followups__title">📅 Follow-up needed ({followUps.length})</h3>
                                {!past && followUps.some(f => !inPlan.has(f.clientId)) && (
                                    <button type="button" className="vfo-btn vfo-btn--sm" onClick={() => followUps.forEach(f => addFollowUp(f))}>Add all</button>
                                )}
                            </div>
                            {followUps.map(f => (
                                <div key={f.visitId} className="vfo-followup">
                                    <div className="vfo-place__main">
                                        <span className="vfo-place__name">{placeTypeOf(f.type).icon} {f.name}</span>
                                        <span className="vfo-place__meta">
                                            {f.due ? (f.due < date ? `Was due ${dayIST(f.due)}` : `Follow up ${dayIST(f.due)}`) : 'No date set'} · visited {dayIST(f.date)}{f.area ? ` · ${f.area}` : ''}
                                        </span>
                                        {(f.met || f.notes) && <span className="vfo-place__meta">{[f.met ? `Met ${f.met}` : '', f.notes].filter(Boolean).join(' · ')}</span>}
                                    </div>
                                    {inPlan.has(f.clientId)
                                        ? <span className="vfo-followup__in">✓ In the plan</span>
                                        : <button type="button" className="vfo-btn vfo-btn--sm vfo-btn--primary" disabled={past} onClick={() => addFollowUp(f)}>Add</button>}
                                </div>
                            ))}
                        </div>
                    )}
                    {stops.length === 0 ? <p className="vfo-muted">No visits on this day. Add places from the list.</p> : (
                        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                            <SortableContext items={stops.map(s => s.key)} strategy={verticalListSortingStrategy}>
                                <ol className="vfo-stops">
                                    {stops.map((s, i) => <PlanStop key={s.key} stop={s} index={i} onPurpose={setPurpose} onRemove={removeStop} />)}
                                </ol>
                            </SortableContext>
                        </DndContext>
                    )}
                    <div className="vfo-tools" style={{ justifyContent: 'space-between' }}>
                        <button type="button" className="vfo-btn" disabled={dirty || !stops.length} title={dirty ? 'Save first' : ''} onClick={() => setDialog('copy')}><Copy size={16} aria-hidden="true" /> Copy to other days</button>
                        <button type="button" className="vfo-btn vfo-btn--primary" disabled={past || !dirty || saving} onClick={save}>{saving ? 'Saving…' : 'Save plan'}</button>
                    </div>
                </section>
            </div>

            {dialog === 'copy' && (
                <div className="vfo-overlay vfo-overlay--center" onClick={e => { if (e.target === e.currentTarget) setDialog(null); }}>
                    <div className="vfo-dialog" role="dialog" aria-modal="true" aria-label="Copy to other days">
                        <h2 className="vfo-card__title">Copy {dayIST(date)}&apos;s visits to</h2>
                        <p className="vfo-muted">Places already planned on a day are not added twice.</p>
                        <div className="vfo-checks">
                            {nextDays.map(d => (
                                <label key={d} className="vfo-check">
                                    <input type="checkbox" checked={copyTo.includes(d)} onChange={e => setCopyTo(c => (e.target.checked ? [...c, d] : c.filter(x => x !== d)))} />
                                    {dayIST(d)}
                                </label>
                            ))}
                        </div>
                        <div className="vfo-tools" style={{ justifyContent: 'flex-end' }}>
                            <button type="button" className="vfo-btn" onClick={() => setDialog(null)}>Cancel</button>
                            <button type="button" className="vfo-btn vfo-btn--primary" disabled={!copyTo.length} onClick={copy}>Copy to {copyTo.length} day{copyTo.length === 1 ? '' : 's'}</button>
                        </div>
                    </div>
                </div>
            )}
            {dialog === 'place' && (
                <div className="vfo-overlay vfo-overlay--center" onClick={e => { if (e.target === e.currentTarget) closePlaceDialog(); }}>
                    <form className="vfo-dialog" role="dialog" aria-modal="true" aria-label="New place" onSubmit={createPlace}>
                        <h2 className="vfo-card__title">New place</h2>
                        <p className="vfo-muted">Saved as a customer. Paste its Google Maps link to fill the details and put it on the map; without one, it is pinned the first time a rep checks in there.</p>
                        <div className="vfo-linkfill">
                            <label className="vfo-field">Google Maps link
                                <span className="vfo-linkfill__row">
                                    {/* type="text": a url box would block Save whenever a pasted message is more than the bare link.
                                        The box shows the link; the whole message is read, so a name shared beside it is used. */}
                                    <input className="vfo-input" type="text" inputMode="url" value={placeLink} onChange={e => setPlaceLink(e.target.value)} placeholder="https://maps.app.goo.gl/… or https://www.google.com/maps/place/…" autoComplete="off" spellCheck={false}
                                        onPaste={e => { const t = e.clipboardData?.getData('text') || ''; const url = firstUrl(t); if (mapsLinkKind(url)) { e.preventDefault(); setPlaceLink(url); readPlaceLink(t); } }} />
                                    <button type="button" className="vfo-btn" disabled={!placeLink.trim() || readingLink} onClick={() => readPlaceLink(placeLink)}>{readingLink ? 'Reading…' : 'Fill'}</button>
                                </span>
                            </label>
                            {linkPlace && <p className="vfo-linkfill__ok" role="status">✓ Filled from the link{linkPlace.pin ? `, pinned at ${linkPlace.pin.lat.toFixed(5)}, ${linkPlace.pin.lng.toFixed(5)}` : ''}. Check the details below.</p>}
                        </div>
                        <label className="vfo-field">Name *<input className="vfo-input" required value={newPlace.name} onChange={e => setNewPlace({ ...newPlace, name: e.target.value })} /></label>
                        <label className="vfo-field">Type
                            <select className="vfo-select" value={newPlace.placeType} onChange={e => setNewPlace({ ...newPlace, placeType: e.target.value })}>
                                {PLACE_TYPES.map(t => <option key={t.key} value={t.key}>{t.icon} {t.label}</option>)}
                            </select>
                        </label>
                        <label className="vfo-field">Area<input className="vfo-input" value={newPlace.area} onChange={e => setNewPlace({ ...newPlace, area: e.target.value })} list="vfo-areas" /></label>
                        <datalist id="vfo-areas">{areas.map(a => <option key={a} value={a} />)}</datalist>
                        <label className="vfo-field">Address<textarea className="vfo-input" rows={2} value={newPlace.address} onChange={e => setNewPlace({ ...newPlace, address: e.target.value })} /></label>
                        <label className="vfo-field">Phone<input className="vfo-input" value={newPlace.phone} onChange={e => setNewPlace({ ...newPlace, phone: e.target.value })} /></label>
                        <label className="vfo-field">Contact person<input className="vfo-input" value={newPlace.contactPerson} onChange={e => setNewPlace({ ...newPlace, contactPerson: e.target.value })} /></label>
                        <div className="vfo-tools" style={{ justifyContent: 'flex-end' }}>
                            <button type="button" className="vfo-btn" onClick={closePlaceDialog}>Cancel</button>
                            <button type="submit" className="vfo-btn vfo-btn--primary" disabled={!newPlace.name.trim()}>Add place</button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
