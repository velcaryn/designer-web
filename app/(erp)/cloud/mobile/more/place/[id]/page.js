'use client';
/**
 * One hospital or clinic: where it is, everyone met there with their numbers,
 * every visit newest first (outcome, notes, photos, who went), and the quotes
 * and invoices made for it. The same record as the dashboard's hospital book.
 */
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, Phone, Navigation, MapPin, FileText } from 'lucide-react';
import { get } from '@/components/mobile/api';
import Photo from '@/components/mobile/Photo';
import { directionsLink } from '@/lib/cloud/field/geo';
import { placeTypeOf, outcomeLabel, dayLabel, timeIST, formatMinutes, formatRupees, shortAddress } from '@/components/field/fmt';

const telOf = (p) => String(p || '').replace(/[^\d+]/g, '');

export default function PlacePage() {
    const { id } = useParams();
    const [state, setState] = useState({ status: 'loading', rec: null, error: '' });

    useEffect(() => {
        let alive = true;
        get(`/api/cloud/erp/field/book/${encodeURIComponent(id)}`).then(r => {
            if (!alive) return;
            if (!r.ok) setState({ status: 'error', rec: null, error: r.status === 404 ? 'This place is not in the book.' : (r.data?.error || 'Could not load the place.') });
            else setState({ status: 'ready', rec: r.data, error: '' });
        });
        return () => { alive = false; };
    }, [id]);

    const back = <Link className="vbf-back" href="/cloud/mobile/more"><ArrowLeft size={18} aria-hidden="true" /> Hospitals &amp; clinics</Link>;
    if (state.status === 'loading') return <>{back}<div className="vbm-skeleton" aria-busy="true"><div /><div /></div></>;
    if (state.status === 'error') return <>{back}<p className="vbm-error" role="alert">{state.error}</p></>;

    const { place, summary, people, visits, documents } = state.rec;
    const t = placeTypeOf(place.placeType);
    const nav = directionsLink({ ...place, geo: place.pin });

    return (
        <>
            {back}
            <section className="vbf-card vbm-placehead">
                <p className="vbm-next__label">{t.icon} {t.label}{place.area ? ` · ${place.area}` : ''}</p>
                <h1 className="vbm-next__name">{place.name}</h1>
                {place.address && <p className="vbf-muted">{shortAddress(place.address)}</p>}
                <div className="vbf-row">
                    {place.phone && <a className="vbf-btn vbf-btn--sm vbf-btn--primary" href={`tel:${telOf(place.phone)}`}><Phone size={15} aria-hidden="true" /> {place.phone}</a>}
                    {nav && <a className="vbf-btn vbf-btn--sm" href={nav} target="_blank" rel="noopener noreferrer"><Navigation size={15} aria-hidden="true" /> Directions</a>}
                    {place.pinLink && <a className="vbf-btn vbf-btn--sm" href={place.pinLink} target="_blank" rel="noopener noreferrer"><MapPin size={15} aria-hidden="true" /> Pin</a>}
                </div>
                <dl className="vbm-facts">
                    <div><dt>Visits</dt><dd>{summary.visits}{summary.skipped ? ` (+${summary.skipped} skipped)` : ''}</dd></div>
                    <div><dt>First visit</dt><dd>{summary.firstVisit ? dayLabel(summary.firstVisit.date) : '-'}</dd></div>
                    <div><dt>Last visit</dt><dd>{summary.lastVisit ? `${dayLabel(summary.lastVisit.date)}` : '-'}</dd></div>
                    <div><dt>Next</dt><dd>{summary.nextVisit ? dayLabel(summary.nextVisit.date) : '-'}</dd></div>
                    <div><dt>Time on site</dt><dd>{summary.minutesOnSite ? formatMinutes(summary.minutesOnSite) : '-'}</dd></div>
                    <div><dt>Follow-up</dt><dd>{summary.followUp ? (summary.followUp.due ? dayLabel(summary.followUp.due) : 'Open') : '-'}</dd></div>
                </dl>
            </section>

            {people.length > 0 && (
                <section aria-labelledby="vbm-people-h">
                    <h2 id="vbm-people-h" className="vbf-section-title">People</h2>
                    <ul className="vbm-people vbf-card">
                        {people.map((p, i) => (
                            <li key={i}>
                                <span><strong>{p.name || (p.firstMet ? 'Name not noted' : 'Main number')}</strong>{p.designation ? `, ${p.designation}` : ''}<br /><span className="vbf-muted">{p.firstMet ? `First met ${dayLabel(p.firstMet)}` : 'On the customer record'}{p.email ? ` · ${p.email}` : ''}</span></span>
                                {p.phone && <a className="vbf-btn vbf-btn--sm" href={`tel:${telOf(p.phone)}`}><Phone size={15} aria-hidden="true" /> {p.phone}</a>}
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            <section aria-labelledby="vbm-visits-h">
                <h2 id="vbm-visits-h" className="vbf-section-title">Visits</h2>
                {visits.length === 0 && <p className="vbf-muted">No visits yet.</p>}
                <ul className="vbm-visitlist">
                    {visits.map(v => (
                        <li key={v._id} className="vbf-card">
                            <p className="vbm-visit__head"><strong>{dayLabel(v.date)}</strong> · {v.employeeName}{v.status === 'completed' ? ` · ${timeIST(v.checkIn?.at)} to ${timeIST(v.checkOut?.at)}` : ''}</p>
                            <p>{v.status === 'completed' ? (outcomeLabel(v.outcome) || 'Done') : v.status === 'skipped' ? `Skipped${v.skipReason ? `: ${v.skipReason}` : ''}` : v.status === 'in_progress' ? 'Checked in now' : 'Planned'}</p>
                            {v.notes && <p className="vbm-notes">{v.notes}</p>}
                            {v.contacts?.length > 0 && <p className="vbf-muted">Met {v.contacts.map(c => [c.name, c.designation].filter(Boolean).join(', ')).filter(Boolean).join('; ')}</p>}
                            {v.nextFollowUp && <p className="vbm-follow">🔁 Follow up on {dayLabel(v.nextFollowUp)}</p>}
                            {v.photoUrls?.length > 0 && (
                                <div className="vbm-photos">{v.photoUrls.map(src => <Photo key={src} src={src} alt={`Card photo, ${dayLabel(v.date)}`} />)}</div>
                            )}
                        </li>
                    ))}
                </ul>
            </section>

            {documents.length > 0 && (
                <section aria-labelledby="vbm-docs-h">
                    <h2 id="vbm-docs-h" className="vbf-section-title">Quotes &amp; invoices</h2>
                    <ul className="vbm-docs vbf-card">
                        {documents.map(d => (
                            <li key={d._id}>
                                <a href={`/api/cloud/documents/${d._id}/pdf`} target="_blank" rel="noopener noreferrer"><FileText size={16} aria-hidden="true" /> {d.docType} {d.docNumber || '(draft)'}</a>
                                <span>{formatRupees(d.grandTotal)}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </>
    );
}
