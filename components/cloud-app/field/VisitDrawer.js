'use client';
/** One field visit in full, for the office: times, places on the map, people met, card photos, notes and documents. */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { formatMinutes, formatRupees, outcomeLabel, placeTypeOf } from '@/lib/cloud/field/constants';
import { timeIST, dayIST, visitFlags, legText } from './fieldUi';

export default function VisitDrawer({ visitId, onClose }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState('');

    useEffect(() => {
        let alive = true;
        fetch(`/api/cloud/erp/field/visits/${visitId}`).then(r => r.json().then(d => ({ ok: r.ok, d }))).then(({ ok, d }) => {
            if (!alive) return;
            if (ok) setData(d); else setError(d.error || 'Could not load the visit.');
        }).catch(() => alive && setError('Network error.'));
        const onKey = (e) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => { alive = false; document.removeEventListener('keydown', onKey); };
    }, [visitId, onClose]);

    const v = data?.visit;
    const type = placeTypeOf(v?.place?.type);

    return (
        <div className="vfo-overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
            <aside className="vfo-drawer" role="dialog" aria-modal="true" aria-label="Visit">
                <div className="vfo-drawer__head">
                    <div>
                        <h2 className="vfo-title" style={{ fontSize: 19 }}>{v ? `${type.icon} ${v.place?.name}` : 'Visit'}</h2>
                        {v && <p className="vfo-sub">{v.employeeName} · {dayIST(v.date)}{v.planned ? '' : ' · added by the rep'}</p>}
                    </div>
                    <button type="button" className="vfo-btn vfo-btn--sm" onClick={onClose} aria-label="Close"><X size={16} aria-hidden="true" /></button>
                </div>
                {error && <p className="vfo-muted" role="alert">{error}</p>}
                {!v && !error && <p className="vfo-muted">Loading…</p>}
                {v && <VisitDetails v={v} details={data} />}
            </aside>
        </div>
    );
}

/**
 * Everything about one visit, for the office: used by the drawer (Reports)
 * and inline on the Field board. details: { maps, photos, documents, place? },
 * or null while it is still on its way (the board loads it in the background).
 */
export function VisitDetails({ v, details }) {
    const flags = visitFlags(v);
    const data = details || { maps: {}, photos: [], documents: [] };
    const place = details?.place || null;
    const ci = v.checkIn;
    return (
        <>
            {flags.length > 0 && <div className="vfo-card" style={{ background: 'var(--status-warning-bg)', borderColor: 'var(--status-warning-border)' }}>{flags.map(f => <span key={f} className="vfo-flag">⚠ {f}</span>)}</div>}
            <dl className="vfo-dl">
                <dt>Status</dt><dd>{v.status === 'completed' ? '✓ Completed' : v.status === 'in_progress' ? '📍 In progress' : v.status === 'skipped' ? `⏭ Skipped: ${v.skipReason}` : '🗒 Planned'}</dd>
                {v.followUp?.date && <><dt>Why</dt><dd>📅 Follow-up from the visit on {dayIST(v.followUp.date)}</dd></>}
                {v.purpose && <><dt>Purpose</dt><dd>{v.purpose}</dd></>}
                {place?.address && <><dt>Address</dt><dd>{place.address}</dd></>}
                {place?.phone && <><dt>Phone</dt><dd><a href={`tel:${place.phone.replace(/[^\d+]/g, '')}`}>{place.phone}</a>{place.contactPerson ? ` · ${place.contactPerson}` : ''}</dd></>}
                {ci?.at && <><dt>Checked in</dt><dd>{timeIST(ci.at)}{Number.isFinite(ci.distanceM) ? ` · ${ci.distanceM} m from the pin` : ''}{ci.timeSource === 'device' ? ' · sent later, phone time' : ''}{ci.device ? ` · ${ci.device}` : ''}</dd></>}
                {v.checkOut?.at && <><dt>Checked out</dt><dd>{timeIST(v.checkOut.at)}</dd></>}
                {Number.isFinite(v.onSiteMin) && <><dt>On site</dt><dd>{formatMinutes(v.onSiteMin)}</dd></>}
                {ci?.travel && <><dt>Travel</dt><dd>{legText(ci.travel)}</dd></>}
                {v.outcome && <><dt>Outcome</dt><dd>{outcomeLabel(v.outcome)}{v.outcome === 'follow_up' && v.nextFollowUp ? ` · follow up ${dayIST(v.nextFollowUp)}` : ''}</dd></>}
            </dl>
            {(data.maps.checkIn || data.maps.checkOut || data.maps.pin || place?.mapsUrl) && (
                <div className="vfo-tools">
                    {data.maps.checkIn && <a className="vfo-btn vfo-btn--sm" href={data.maps.checkIn} target="_blank" rel="noopener noreferrer">Check-in on map</a>}
                    {data.maps.checkOut && <a className="vfo-btn vfo-btn--sm" href={data.maps.checkOut} target="_blank" rel="noopener noreferrer">Check-out on map</a>}
                    {data.maps.pin && <a className="vfo-btn vfo-btn--sm" href={data.maps.pin} target="_blank" rel="noopener noreferrer">The place&apos;s pin</a>}
                    {place?.mapsUrl && <a className="vfo-btn vfo-btn--sm" href={place.mapsUrl} target="_blank" rel="noopener noreferrer">Google Maps listing</a>}
                </div>
            )}
            {v.contacts.length > 0 && (
                <section className="vfo-card">
                    <h3 className="vfo-card__title">People met</h3>
                    {v.contacts.map((c, i) => <div key={i} style={{ fontSize: 13.5 }}><strong>{c.name}</strong>{c.designation ? `, ${c.designation}` : ''}<div className="vfo-muted">{[c.phone, c.email].filter(Boolean).join(' · ')}</div></div>)}
                </section>
            )}
            {data.photos.length > 0 && (
                <section className="vfo-card">
                    <h3 className="vfo-card__title">Visiting cards</h3>
                    <div className="vfo-photos">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {data.photos.map(src => <a key={src} href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt="Visiting card" /></a>)}
                    </div>
                </section>
            )}
            {v.notes && <section className="vfo-card"><h3 className="vfo-card__title">Notes</h3><p className="vfo-notes">{v.notes}</p></section>}
            {data.documents.length > 0 && (
                <section className="vfo-card">
                    <h3 className="vfo-card__title">Quotes and invoices</h3>
                    {data.documents.map(d => (
                        <div key={d._id} className="vfo-figs" style={{ justifyContent: 'space-between' }}>
                            <span>{d.docType} <strong>{d.docNumber || 'draft'}</strong>{d.approval === 'pending' && d.status === 'draft' ? ' · waiting for approval' : d.approval === 'sent_back' && d.status === 'draft' ? ' · sent back' : ''}</span>
                            <strong>{formatRupees(d.grandTotal)}</strong>
                        </div>
                    ))}
                    {data.documents.some(d => d.approval === 'pending' && d.status === 'draft') && <Link className="vfo-btn vfo-btn--sm" href="/cloud/dashboard/documents?approval=pending">Review in Documents</Link>}
                </section>
            )}
            {!details && <p className="vfo-muted">Loading the map links, photos and documents…</p>}
        </>
    );
}
