'use client';
/**
 * "+ Visit": a stop that was not on today's plan. Pick a customer, or add a
 * new place there and then (it is saved as a customer, marked as added from
 * the field, for the office to complete).
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import Sheet from './Sheet';
import { api } from './api';
import { PLACE_TYPES, placeTypeOf } from './fmt';

export default function AddVisitSheet({ onClose }) {
    const router = useRouter();
    const [q, setQ] = useState('');
    const [places, setPlaces] = useState(null);
    const [mode, setMode] = useState('find');
    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState({ name: '', placeType: 'hospital', area: '', address: '', phone: '', contactPerson: '' });

    useEffect(() => {
        const t = setTimeout(() => {
            api(`/api/cloud/field/places${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`).then(r => setPlaces(r.ok ? r.data.places || [] : []));
        }, q ? 250 : 0);
        return () => clearTimeout(t);
    }, [q]);

    async function add(body) {
        setBusy(true);
        const r = await api('/api/cloud/field/visits', { method: 'POST', body });
        setBusy(false);
        if (!r.ok) { toast.error(r.data?.error || 'Could not add the visit.'); return; }
        toast.success(r.data.existing ? 'Already on today’s list.' : 'Added to today.');
        onClose();
        router.push(`/cloud/field/visit/${r.data.visit._id}`);
    }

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
                    <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => { setForm(f => ({ ...f, name: q.trim() })); setMode('new'); }}>+ A new place</button>
                </>
            ) : (
                <form className="vbf-card" style={{ boxShadow: 'none', padding: 0, border: 0 }} onSubmit={e => { e.preventDefault(); if (form.name.trim()) add({ newPlace: form }); }}>
                    <label className="vbf-field"><span className="vbf-label">Name *</span>
                        <input className="vbf-input" required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Sri Ram Hospital" />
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
                        <input className="vbf-input" value={form.area} onChange={e => setForm({ ...form, area: e.target.value })} placeholder="Palayamkottai" />
                    </label>
                    <label className="vbf-field"><span className="vbf-label">Address</span>
                        <textarea className="vbf-textarea" rows={2} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
                    </label>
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
