'use client';
/**
 * "+ Visit": a stop that was not on today's plan. Pick a customer, or add a
 * new place there and then (it is saved as a customer, marked as added from
 * the field, for the office to complete).
 *
 * A new place can be filled from a Google Maps link: in Maps, Share, Copy
 * link, paste. The name, address, area and the map pin come from the link;
 * anything already typed stays, and every box can still be changed.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { MapPin } from 'lucide-react';
import Sheet from './Sheet';
import { api } from './api';
import { PLACE_TYPES, placeTypeOf } from './fmt';
import { mergeLinkedPlace } from '@/lib/cloud/field/constants';
import { firstUrl, mapsLinkKind } from '@/lib/cloud/field/mapsLink';

const EMPTY = { name: '', placeType: 'hospital', area: '', address: '', phone: '', contactPerson: '' };

export default function AddVisitSheet({ onClose }) {
    const router = useRouter();
    const [q, setQ] = useState('');
    const [places, setPlaces] = useState(null);
    const [mode, setMode] = useState('find');
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(EMPTY);
    const [link, setLink] = useState('');
    const [reading, setReading] = useState(false);
    const [fromLink, setFromLink] = useState(null); // { pin, url } once a link was read
    const linkBox = useRef(null);

    useEffect(() => {
        const t = setTimeout(() => {
            api(`/api/cloud/field/places${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`).then(r => setPlaces(r.ok ? r.data.places || [] : []));
        }, q ? 250 : 0);
        return () => clearTimeout(t);
    }, [q]);

    useEffect(() => { if (mode === 'link') linkBox.current?.focus(); }, [mode]);

    async function add(body) {
        setBusy(true);
        const r = await api('/api/cloud/field/visits', { method: 'POST', body });
        setBusy(false);
        if (!r.ok) { toast.error(r.data?.error || 'Could not add the visit.'); return; }
        const name = r.data.visit?.place?.name || 'That place';
        toast.success(r.data.existing ? `${name} is already on today’s list.` : r.data.samePlace ? `${name} is already a customer: added a visit there.` : 'Added to today.');
        onClose();
        router.push(`/cloud/field/visit/${r.data.visit._id}`);
    }

    async function readLink(text) {
        const value = String(text || '').trim();
        if (!mapsLinkKind(firstUrl(value))) { toast.error('Paste a link from Google Maps.'); return; }
        setReading(true);
        const r = await api('/api/cloud/field/places/from-link', { method: 'POST', body: { link: value } });
        setReading(false);
        if (!r.ok) { toast.error(r.data?.error || 'Could not read that link.'); return; }
        const p = r.data.place;
        setForm(f => mergeLinkedPlace(f, p));
        setFromLink({ pin: Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: p.lat, lng: p.lng } : null, url: p.url || '' });
        setMode('new');
    }

    // A shared message is often the name, the address and the link: the box
    // shows the link alone, and the whole message is read, so the name is used.
    function onPaste(e) {
        const text = e.clipboardData?.getData('text') || '';
        const url = firstUrl(text);
        if (!mapsLinkKind(url)) return;
        e.preventDefault();
        setLink(url);
        readLink(text);
    }

    function submit(e) {
        e.preventDefault();
        if (!form.name.trim()) return;
        add({ newPlace: { ...form, geo: fromLink?.pin || null, mapsUrl: fromLink?.url || '' } });
    }

    const linkField = (
        <div className="vbf-linkfill">
            <label className="vbf-field">
                <span className="vbf-label">Google Maps link</span>
                <div className="vbf-linkfill__row">
                    {/* type="text": a url box would block "Add and open" whenever a pasted message is more than the bare link. */}
                    <input ref={linkBox} className="vbf-input" type="text" inputMode="url" value={link} onChange={e => setLink(e.target.value)} onPaste={onPaste}
                        placeholder="Paste the place's link" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="vbf-link-help" />
                    <button type="button" className="vbf-btn" onClick={() => readLink(link)} disabled={!link.trim() || reading}>{reading ? 'Reading…' : 'Fill'}</button>
                </div>
            </label>
            {fromLink ? (
                <p id="vbf-link-help" className="vbf-linkfill__ok" role="status">
                    ✓ Filled from the link{fromLink.pin ? ', with its place on the map' : ''}. Check the details below.
                </p>
            ) : (
                <p id="vbf-link-help" className="vbf-muted">In Google Maps, open the place, tap <strong>Share</strong>, then <strong>Copy link</strong>. Long and short links both work.</p>
            )}
        </div>
    );

    return (
        <Sheet title={mode === 'find' ? 'Add a visit' : 'New place'} icon="➕" onClose={onClose} tall>
            {mode === 'find' ? (
                <>
                    <input className="vbf-input" type="search" placeholder="Search hospitals, clinics, pharmacies" value={q} onChange={e => setQ(e.target.value)} aria-label="Search places" />
                    {places === null ? <p className="vbf-muted">Loading…</p> : (
                        <ul className="vbf-list">
                            {places.map(p => (
                                <li key={p._id}>
                                    <button type="button" className="vbf-list__item" disabled={busy} onClick={() => add({ clientId: p._id })}>
                                        <span className="vbf-list__icon" aria-hidden="true">{placeTypeOf(p.placeType).icon}</span>
                                        <span className="vbf-list__main">
                                            <span className="vbf-list__title">{p.name}</span>
                                            <span className="vbf-list__sub">{[p.area, p.address].filter(Boolean).join(' · ') || placeTypeOf(p.placeType).label}</span>
                                        </span>
                                    </button>
                                </li>
                            ))}
                            {places.length === 0 && <li className="vbf-muted" style={{ padding: '12px 4px' }}>No place by that name. Add it as a new place.</li>}
                        </ul>
                    )}
                    <div className="vbf-grid2">
                        <button type="button" className="vbf-btn vbf-btn--ghost" onClick={() => { setForm(f => ({ ...f, name: q.trim() })); setMode('new'); }}>+ A new place</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost" onClick={() => { setForm(f => ({ ...f, name: q.trim() })); setMode('link'); }}><MapPin size={18} aria-hidden="true" /> From Maps link</button>
                    </div>
                </>
            ) : (
                <form className="vbf-newplace" onSubmit={submit}>
                    {linkField}
                    <label className="vbf-field"><span className="vbf-label">Name *</span>
                        <input className="vbf-input" required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Sri Ram Hospital" />
                    </label>
                    <div className="vbf-field"><span className="vbf-label">Type</span>
                        <div className="vbf-row">
                            {PLACE_TYPES.map(t => (
                                <button key={t.key} type="button" className={`vbf-chip${form.placeType === t.key ? ' is-active' : ''}`} aria-pressed={form.placeType === t.key} onClick={() => setForm({ ...form, placeType: t.key })}>
                                    <span aria-hidden="true">{t.icon}</span> {t.label}
                                </button>
                            ))}
                        </div>
                    </div>
                    <label className="vbf-field"><span className="vbf-label">Area</span>
                        <input className="vbf-input" value={form.area} onChange={e => setForm({ ...form, area: e.target.value })} placeholder="e.g. Palayamkottai" />
                    </label>
                    <label className="vbf-field"><span className="vbf-label">Address</span>
                        <textarea className="vbf-textarea" rows={2} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
                    </label>
                    {fromLink?.pin && (
                        <div className="vbf-pinnote">
                            <span aria-hidden="true">📍</span>
                            <span className="vbf-pinnote__text">On the map from the link. Your check-in here is measured against it.</span>
                            <button type="button" className="vbf-linkbtn" onClick={() => setFromLink(l => ({ ...l, pin: null }))}>Remove</button>
                        </div>
                    )}
                    <div className="vbf-grid2">
                        <label className="vbf-field"><span className="vbf-label">Phone</span>
                            <input className="vbf-input" inputMode="tel" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} />
                        </label>
                        <label className="vbf-field"><span className="vbf-label">Contact person</span>
                            <input className="vbf-input" value={form.contactPerson} onChange={e => setForm({ ...form, contactPerson: e.target.value })} />
                        </label>
                    </div>
                    <div className="vbf-sheet__actions">
                        <button type="submit" className="vbf-btn vbf-btn--primary vbf-btn--block" disabled={busy || !form.name.trim()}>{busy ? 'Adding…' : 'Add and open'}</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setMode('find')}>Back to search</button>
                    </div>
                </form>
            )}
        </Sheet>
    );
}
