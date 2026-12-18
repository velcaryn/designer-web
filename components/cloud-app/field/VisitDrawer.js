'use client';
/**
 * One field visit in full, for the office. VisitDetails is the panel the
 * Field board opens under a stop; VisitDrawer shows the same panel beside
 * the Reports table. Three columns where there is room, one in the drawer:
 * what happened at the place (times, travel, location checks), what the rep
 * recorded (outcome, people, notes, cards, documents, and plainly what is
 * missing), and the place itself with its earlier visits. Under them, the
 * office's own note and the follow-up controls.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { X } from 'lucide-react';
import { formatMinutes, formatRupees, outcomeLabel, placeTypeOf } from '@/lib/cloud/field/constants';
import { timeIST, dayIST, dayAndTime, visitFlags, legFrom, legText, reportGaps, contactLine, VisitBadge, OUTCOME_META } from './fieldUi';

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
                {v && <VisitDetails v={v} details={data} onSaved={nv => setData(d => ({ ...d, visit: nv }))} />}
            </aside>
        </div>
    );
}

const NotRecorded = ({ children = 'Not recorded' }) => <span className="vfo-none">{children}</span>;

function Row({ icon, label, children }) {
    return (
        <li className="vfo-tl__row">
            <span className="vfo-tl__icon" aria-hidden="true">{icon}</span>
            <span className="vfo-tl__label">{label}</span>
            <span className="vfo-tl__value">{children}</span>
        </li>
    );
}

/** Where the phone was at a check-in or check-out, against the place's pin. */
function whereText(fix, ev, kind) {
    if (!ev?.at) return null;
    if (ev.fixPending) return <span className="vfo-flag">⚠ The phone has not sent this location</span>;
    if (kind === 'in' && ev.noFix) return <span className="vfo-flag">⚠ No location: {ev.noFixReason || 'no reason given'}</span>;
    if (kind === 'in' && ev.offsite) return <span className="vfo-flag">⚠ {Math.round((ev.distanceM || 0) / 100) / 10} km from the place{ev.offsiteReason ? `: ${ev.offsiteReason}` : ', no reason given'}</span>;
    if (Number.isFinite(ev.distanceM)) return <span className="vfo-ok">✓ {ev.distanceM} m from the place&apos;s pin</span>;
    return fix ? <span className="vfo-ok">✓ Location recorded</span> : null;
}

/**
 * Everything about one visit. details: { maps, photos, documents, place, history },
 * or null while it is still on its way (the board loads it in the background).
 * visitsById names the stop a travel leg came from; onSaved(visit) takes the
 * visit back after the office changes it.
 */
export function VisitDetails({ v, details, visitsById = null, onSaved = null }) {
    const flags = visitFlags(v);
    const gaps = reportGaps(v);
    const d = details || { maps: {}, photos: [], documents: [], history: null };
    const place = d.place || null;
    const ci = v.checkIn, co = v.checkOut;
    const rep = v.employeeName ? v.employeeName.split(' ')[0] : 'The rep';
    const leg = visitsById ? legFrom(ci?.travel, visitsById) : legText(ci?.travel);
    const phone = place?.phone || v.place?.phone || '';

    return (
        <div className="vfo-panel">
            {flags.length > 0 && <div className="vfo-panel__warn" role="note">{flags.map(f => <span key={f}>⚠ {f}</span>)}</div>}
            <div className="vfo-panel__grid">
                <section className="vfo-panel__col" aria-label="At the place">
                    <h3 className="vfo-panel__title">At the place</h3>
                    <ul className="vfo-tl">
                        {v.followUp?.date && <Row icon="📅" label="Why">Follow-up of the visit on {dayIST(v.followUp.date)}</Row>}
                        {v.purpose && !v.followUp?.date && <Row icon="🗒" label="Office's note">{v.purpose}</Row>}
                        {leg && <Row icon="🚗" label="Travel">{leg}{ci?.travel?.minutes > 60 ? <span className="vfo-muted"> (a long gap: a break, or another errand)</span> : null}</Row>}
                        <Row icon="➡" label="Arrived">{ci?.at ? <>{timeIST(ci.at)}{ci.timeSource === 'device' ? ' (phone time, sent later)' : ''}<br />{whereText(ci.fix, ci, 'in')}</> : <NotRecorded>{v.status === 'skipped' ? `Skipped: ${v.skipReason || 'no reason'}` : 'Not yet'}</NotRecorded>}</Row>
                        {ci?.at && <Row icon="⬅" label="Left">{co?.at ? <>{timeIST(co.at)}{co.manual ? ' (time typed in)' : co.auto ? ' (closed at end of day)' : ''}<br />{whereText(co.fix, co, 'out')}</> : <NotRecorded>Still there</NotRecorded>}</Row>}
                        {Number.isFinite(v.onSiteMin) && <Row icon="⏱" label="On site"><strong>{formatMinutes(v.onSiteMin)}</strong></Row>}
                        {ci?.device && <Row icon="📱" label="Phone">{ci.device}</Row>}
                    </ul>
                    {(d.maps?.checkIn || d.maps?.checkOut || d.maps?.pin) && (
                        <div className="vfo-linkrow">
                            {d.maps.checkIn && <a className="vfo-btn vfo-btn--sm" href={d.maps.checkIn} target="_blank" rel="noopener noreferrer">Check-in on map</a>}
                            {d.maps.checkOut && <a className="vfo-btn vfo-btn--sm" href={d.maps.checkOut} target="_blank" rel="noopener noreferrer">Check-out on map</a>}
                            {d.maps.pin && <a className="vfo-btn vfo-btn--sm" href={d.maps.pin} target="_blank" rel="noopener noreferrer">Place&apos;s pin</a>}
                        </div>
                    )}
                </section>

                <section className="vfo-panel__col" aria-label={`What ${rep} recorded`}>
                    <h3 className="vfo-panel__title">What {rep} recorded</h3>
                    <div className="vfo-rec">
                        <div className="vfo-rec__item">
                            <span className="vfo-rec__label">Outcome</span>
                            <span><VisitBadge v={v} />{v.outcome === 'follow_up' && <span className="vfo-rec__sub">{v.nextFollowUp ? `Follow up on ${dayIST(v.nextFollowUp)}` : 'No follow-up date given'}</span>}</span>
                        </div>
                        <div className="vfo-rec__item">
                            <span className="vfo-rec__label">Met</span>
                            <span>{v.contacts.length ? v.contacts.map((c, i) => (
                                <span key={i} className="vfo-person">
                                    <strong>{c.name || 'Name not taken'}</strong>{c.designation ? `, ${c.designation}` : ''}
                                    {c.phone && <> · <a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`}>{c.phone}</a></>}
                                    {c.email && <> · <a href={`mailto:${c.email}`}>{c.email}</a></>}
                                </span>
                            )) : <NotRecorded>{v.outcome === 'not_met' ? 'Nobody met' : 'Not recorded'}</NotRecorded>}</span>
                        </div>
                        <div className="vfo-rec__item">
                            <span className="vfo-rec__label">Notes</span>
                            {v.notes ? <p className="vfo-notes">{v.notes}</p> : <NotRecorded />}
                        </div>
                        <div className="vfo-rec__item">
                            <span className="vfo-rec__label">Card</span>
                            {d.photos?.length ? (
                                <div className="vfo-photos">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    {d.photos.map(src => <a key={src} href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt="Visiting card" /></a>)}
                                </div>
                            ) : v.photos?.length ? <span className="vfo-muted">Loading {v.photos.length} photo{v.photos.length === 1 ? '' : 's'}…</span> : <NotRecorded>No photo</NotRecorded>}
                        </div>
                        {(d.documents?.length > 0 || v.documents?.length > 0) && (
                            <div className="vfo-rec__item">
                                <span className="vfo-rec__label">Quotes, invoices</span>
                                <span>
                                    {(d.documents || []).map(doc => (
                                        <span key={doc._id} className="vfo-person">
                                            {doc.docType} <strong>{doc.docNumber || 'draft'}</strong> · {formatRupees(doc.grandTotal)}
                                            {doc.approval === 'pending' && doc.status === 'draft' ? ' · waiting for your approval' : doc.approval === 'sent_back' && doc.status === 'draft' ? ' · sent back' : ''}
                                        </span>
                                    ))}
                                    {(d.documents || []).some(doc => doc.approval === 'pending' && doc.status === 'draft') && <Link className="vfo-btn vfo-btn--sm" href="/cloud/dashboard/documents?approval=pending">Review in Documents</Link>}
                                </span>
                            </div>
                        )}
                    </div>
                    {gaps.length > 0 && <p className="vfo-gaps">Missing from {rep}&apos;s report: {gaps.join(', ').toLowerCase()}.</p>}
                </section>

                <section className="vfo-panel__col" aria-label="The place">
                    <h3 className="vfo-panel__title">{placeTypeOf(v.place?.type).label}{v.place?.area ? ` · ${v.place.area}` : ''}</h3>
                    <ul className="vfo-tl">
                        <Row icon="📍" label="Address">{place?.address || v.place?.address || <NotRecorded>No address</NotRecorded>}</Row>
                        <Row icon="📞" label="Phone">{phone ? <a href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a> : <NotRecorded>No phone</NotRecorded>}{place?.contactPerson ? ` · ${place.contactPerson}` : ''}</Row>
                    </ul>
                    {place?.mapsUrl && <div className="vfo-linkrow"><a className="vfo-btn vfo-btn--sm" href={place.mapsUrl} target="_blank" rel="noopener noreferrer">Google Maps listing</a></div>}
                    <h4 className="vfo-panel__sub">Earlier visits here</h4>
                    {!details ? <span className="vfo-muted">Loading…</span> : !d.history?.length ? <span className="vfo-muted">None in the last 120 days. This is the first.</span> : (
                        <ol className="vfo-history">
                            {d.history.map(h => (
                                <li key={h.visitId}>
                                    <span className="vfo-history__when">{dayIST(h.date)}{h.employeeName && h.employeeName !== v.employeeName ? ` · ${h.employeeName}` : ''}</span>
                                    <span className="vfo-history__what">
                                        {h.status === 'completed' ? <><span aria-hidden="true">{OUTCOME_META[h.outcome]?.icon || '•'}</span> {outcomeLabel(h.outcome)}{h.outcome === 'follow_up' && h.nextFollowUp ? `, for ${dayIST(h.nextFollowUp)}` : ''}</>
                                            : h.status === 'skipped' ? `⏭ Skipped${h.skipReason ? `: ${h.skipReason}` : ''}` : h.status === 'in_progress' ? '📍 In progress' : '🗒 Planned'}
                                    </span>
                                    {h.met.length > 0 && <span className="vfo-history__more">Met {h.met.join('; ')}</span>}
                                    {h.notes && <span className="vfo-history__more">“{h.notes}”</span>}
                                    {h.officeNote && <span className="vfo-history__more">Office: {h.officeNote}</span>}
                                </li>
                            ))}
                        </ol>
                    )}
                </section>
            </div>
            <OfficeBox key={v._id} v={v} onSaved={onSaved} />
        </div>
    );
}

/** The office's own note on a visit, and the follow-up date and done switch for a follow-up. */
function OfficeBox({ v, onSaved }) {
    const [note, setNote] = useState(v.office?.note || '');
    const [saved, setSaved] = useState(v.office || null);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const isFollowUp = v.status === 'completed' && v.outcome === 'follow_up';
    const dirty = note.trim() !== (saved?.note || '');

    async function patch(body, what) {
        setBusy(what); setError('');
        try {
            const r = await fetch(`/api/cloud/erp/field/visits/${v._id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) { setError(d.error || 'Could not save.'); return null; }
            onSaved?.(d.visit);
            return d.visit;
        } catch { setError('Network error.'); return null; } finally { setBusy(''); }
    }
    async function saveNote() {
        const nv = await patch({ officeNote: note }, 'note');
        if (nv) { setSaved(nv.office); setNote(nv.office?.note || ''); }
    }

    if (v.status === 'planned') return null;
    return (
        <section className={`vfo-office${isFollowUp ? ' vfo-office--fu' : ''}`} aria-label="Office">
            <div className="vfo-office__note">
                <label className="vfo-panel__title" htmlFor={`office-${v._id}`}>🏢 Office note <span className="vfo-panel__aside">only the office sees this</span></label>
                <textarea id={`office-${v._id}`} className="vfo-input vfo-textarea vfo-office__text" maxLength={1000} placeholder={`What you learnt about this visit, e.g. from a call with ${v.employeeName ? v.employeeName.split(' ')[0] : 'the rep'} or the customer.`}
                    value={note} onChange={e => setNote(e.target.value)} />
                <div className="vfo-office__bar">
                    <span className="vfo-muted">{saved?.at ? `Saved by ${saved.by?.name || 'the office'}, ${dayAndTime(saved.at)}` : ''}</span>
                    <button type="button" className="vfo-btn vfo-btn--sm vfo-btn--primary" disabled={!dirty || busy === 'note'} onClick={saveNote}>{busy === 'note' ? 'Saving…' : 'Save note'}</button>
                </div>
            </div>
            {isFollowUp && (
                <div className="vfo-office__fu">
                    <span className="vfo-panel__title">📅 Follow-up</span>
                    {v.followUpClosed ? (
                        <>
                            <span className="vfo-ok">✓ Marked done by {v.followUpClosed.by?.name || 'the office'}, {dayAndTime(v.followUpClosed.at)}</span>
                            <button type="button" className="vfo-btn vfo-btn--sm" disabled={!!busy} onClick={() => patch({ followUpClosed: false }, 'close')}>Open it again</button>
                        </>
                    ) : (
                        <>
                            <label className="vfo-field">Due on
                                <input className="vfo-input" type="date" value={v.nextFollowUp || ''} disabled={!!busy}
                                    onChange={e => patch({ nextFollowUp: e.target.value || null }, 'date')} />
                            </label>
                            <button type="button" className="vfo-btn vfo-btn--sm" disabled={!!busy} onClick={() => patch({ followUpClosed: true }, 'close')}>✓ Mark follow-up done</button>
                        </>
                    )}
                </div>
            )}
            {error && <p className="vfo-flag" role="alert">{error}</p>}
        </section>
    );
}
