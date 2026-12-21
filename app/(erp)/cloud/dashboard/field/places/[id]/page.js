'use client';
/**
 * One hospital or clinic in full: where it is (address, phone, pin on a
 * map), everyone met there, the first and latest visit, every visit with
 * what the rep recorded (people met, notes, card photos, outcome) and what
 * the office added, and its quotes and invoices.
 * Data: GET /api/cloud/erp/field/book/[id] (lib/cloud/field/placeBook.js).
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { ChevronLeft, MapPin, Phone, ExternalLink } from 'lucide-react';
import { placeTypeOf, outcomeLabel, formatMinutes } from '@/lib/cloud/field/constants';
import { dayIST, timeIST, VisitBadge, contactLine, todayIST } from '@/components/cloud-app/field/fieldUi';
import VisitDrawer from '@/components/cloud-app/field/VisitDrawer';
import '@/components/cloud-app/field/fieldOffice.css';
import '@/components/cloud-app/field/placeBook.css';

const PlaceMap = dynamic(() => import('@/components/cloud-app/field/PlaceMap'), { ssr: false, loading: () => <div className="vpb-map vpb-map--single vpb-map--loading">Loading the map…</div> });

const rupees = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const tel = (p) => `tel:${String(p || '').replace(/[^\d+]/g, '')}`;
const dateOf = (at) => (at ? new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

export default function PlaceRecordPage() {
    const { id } = useParams();
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [openVisit, setOpenVisit] = useState(null);

    const load = useCallback(() => {
        fetch(`/api/cloud/erp/field/book/${id}`)
            .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
            .then(setData)
            .catch(s => setError(s === 404 ? 'This place is not in your customer list.' : 'Could not load this place. Refresh to try again.'));
    }, [id]);
    useEffect(() => { load(); }, [load]);

    if (error) return <div className="vfo vpb"><BackLink /><p role="alert" className="vpb-error">{error}</p></div>;
    if (!data) return <div className="vfo vpb"><BackLink /><p className="vfo-none">Loading…</p></div>;

    const { place, summary, people, visits, documents } = data;
    const t = placeTypeOf(place.placeType);
    const today = todayIST();
    const mapLink = place.pinLink || place.mapsUrl;

    return (
        <div className="vfo vpb">
            <BackLink />
            <header className="vpb-rechead">
                <div className="vpb-rechead__text">
                    <p className="vpb-kicker"><span aria-hidden="true">{t.icon}</span> {t.label}{place.area ? ` · ${place.area}` : ''}</p>
                    <h1 className="vfo-title">{place.name}</h1>
                </div>
                <div className="vpb-actions">
                    {place.phone && <a className="vpb-btn" href={tel(place.phone)}><Phone size={16} aria-hidden="true" /> Call</a>}
                    {mapLink && <a className="vpb-btn" href={mapLink} target="_blank" rel="noreferrer"><MapPin size={16} aria-hidden="true" /> Google Maps</a>}
                    <Link className="vpb-btn vpb-btn--primary" href={`/cloud/dashboard/field/plan?date=${today}`}>Plan a visit</Link>
                </div>
            </header>

            <div className="vpb-grid">
                <section className="vpb-card" aria-labelledby="vpb-details">
                    <h2 id="vpb-details" className="vpb-h2">Details</h2>
                    <dl className="vpb-dl">
                        <Row k="Address" v={place.address || <span className="vfo-none">No address saved</span>} />
                        <Row k="Phone" v={place.phone ? <a href={tel(place.phone)}>{place.phone}</a> : <span className="vfo-none">No phone saved</span>} />
                        {place.contactPerson && <Row k="Contact" v={place.contactPerson} />}
                        {place.email && <Row k="Email" v={<a href={`mailto:${place.email}`}>{place.email}</a>} />}
                        {place.gstin && <Row k="GSTIN" v={place.gstin} />}
                        {place.drugLicenceNo && <Row k="Drug licence" v={place.drugLicenceNo} />}
                        {place.addedAt && <Row k="Customer since" v={dateOf(place.addedAt)} />}
                        {place.notes && <Row k="Notes" v={place.notes} />}
                    </dl>
                </section>

                <section className="vpb-card" aria-labelledby="vpb-glance">
                    <h2 id="vpb-glance" className="vpb-h2">Visits at a glance</h2>
                    <dl className="vpb-dl">
                        <Row k="First visit" v={summary.firstVisit ? `${dayIST(summary.firstVisit.date)}${summary.firstVisit.by ? `, ${summary.firstVisit.by}` : ''}` : <span className="vfo-none">Not visited yet</span>} />
                        <Row k="Latest visit" v={summary.lastVisit ? <>{dayIST(summary.lastVisit.date)}, {outcomeLabel(summary.lastVisit.outcome) || 'done'}</> : <span className="vfo-none">None</span>} />
                        <Row k="Visits" v={`${summary.visits}${summary.skipped ? ` (${summary.skipped} skipped)` : ''}`} />
                        {summary.minutesOnSite > 0 && <Row k="Time there" v={formatMinutes(summary.minutesOnSite)} />}
                        <Row k="Next" v={summary.nextVisit ? `Planned ${dayIST(summary.nextVisit.date)}${summary.nextVisit.by ? `, ${summary.nextVisit.by}` : ''}` : <span className="vfo-none">Nothing planned</span>} />
                        {summary.followUp && <Row k="Follow-up" v={<span className="vfo-pill vfo-pill--info">📅 Open{summary.followUp.due ? `, due ${dayIST(summary.followUp.due)}` : ', no date set'}</span>} />}
                    </dl>
                </section>

                <section className="vpb-card vpb-card--map" aria-labelledby="vpb-where">
                    <h2 id="vpb-where" className="vpb-h2">Location</h2>
                    {place.pin ? (
                        <>
                            <PlaceMap places={[{ ...place, visits: summary.visits, lastVisit: summary.lastVisit, followUp: summary.followUp }]} single label={`Map of ${place.name}`} />
                            <p className="vpb-meta">
                                {place.pin.lat.toFixed(5)}, {place.pin.lng.toFixed(5)}
                                {place.pin.source === 'maps_link' ? ' · from its Google Maps listing' : place.pin.source ? ' · from the first check-in' : ''}
                                {place.pinLink && <> · <a href={place.pinLink} target="_blank" rel="noreferrer">Open pin <ExternalLink size={12} aria-hidden="true" /></a></>}
                            </p>
                        </>
                    ) : (
                        <p className="vfo-none">No pin yet. The first good check-in here sets it, or add a Google Maps link in the planner.</p>
                    )}
                </section>
            </div>

            <section className="vpb-card" aria-labelledby="vpb-people">
                <h2 id="vpb-people" className="vpb-h2">People met <span className="vpb-count">{people.length}</span></h2>
                {people.length === 0 ? <p className="vfo-none">Nobody recorded yet.</p> : (
                    <div className="vpb-people">
                        {people.map((p, i) => (
                            <div key={i} className="vpb-person">
                                <span className="vpb-person__name">{p.name || 'Name not taken'}</span>
                                {p.designation && <span className="vpb-meta">{p.designation}</span>}
                                <span className="vpb-person__ways">
                                    {p.phone && <a href={tel(p.phone)}>{p.phone}</a>}
                                    {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
                                </span>
                                <span className="vpb-meta">{p.firstMet ? `First met ${dayIST(p.firstMet)}${p.times > 1 ? `, met ${p.times} times` : ''}` : 'From the customer record'}</span>
                            </div>
                        ))}
                    </div>
                )}
            </section>

            <section className="vpb-card" aria-labelledby="vpb-visits">
                <h2 id="vpb-visits" className="vpb-h2">Visits <span className="vpb-count">{visits.length}</span></h2>
                {visits.length === 0 ? <p className="vfo-none">No visit planned or made yet.</p> : (
                    <ol className="vpb-timeline">
                        {visits.map(v => <VisitCard key={v._id} v={v} onOpen={() => setOpenVisit(v._id)} />)}
                    </ol>
                )}
            </section>

            <section className="vpb-card" aria-labelledby="vpb-docs">
                <h2 id="vpb-docs" className="vpb-h2">Quotes and invoices <span className="vpb-count">{documents.length}</span></h2>
                {documents.length === 0 ? <p className="vfo-none">None yet.</p> : (
                    <ul className="vpb-docs">
                        {documents.map(d => (
                            <li key={d._id}>
                                <Link href={`/cloud/dashboard/documents/new?edit=${d._id}`}>{d.docNumber || `${d.docType} draft`}</Link>
                                <span className="vpb-meta">{d.docType === 'Quote' ? 'Quotation' : 'Invoice'} · {dateOf(d.at)}{d.approval === 'pending' ? ' · awaiting approval' : ''}{d.status === 'cancelled' ? ' · cancelled' : ''}</span>
                                <b>{rupees(d.grandTotal)}</b>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {openVisit && <VisitDrawer visitId={openVisit} onClose={() => { setOpenVisit(null); load(); }} />}
        </div>
    );
}

function BackLink() {
    return <Link href="/cloud/dashboard/field/places" className="vpb-back"><ChevronLeft size={16} aria-hidden="true" /> Hospitals &amp; clinics</Link>;
}

function Row({ k, v }) {
    return <div className="vpb-dl__row"><dt>{k}</dt><dd>{v}</dd></div>;
}

function VisitCard({ v, onOpen }) {
    const done = v.status === 'completed';
    const inAt = v.checkIn?.at;
    const outAt = v.checkOut?.at;
    return (
        <li className={`vpb-visit vpb-visit--${v.status}`}>
            <div className="vpb-visit__head">
                <span className="vpb-visit__day">{dayIST(v.date)}</span>
                <span className="vpb-meta">
                    {v.employeeName}
                    {inAt ? ` · ${timeIST(inAt)}${outAt ? ` to ${timeIST(outAt)}` : ''}` : ''}
                    {v.onSiteMin ? ` · ${formatMinutes(v.onSiteMin)} there` : ''}
                </span>
                <VisitBadge v={v} />
            </div>
            {v.purpose && <p className="vpb-visit__line"><b>Why:</b> {v.purpose}</p>}
            {done && (
                <>
                    <p className="vpb-visit__line"><b>Met:</b> {(v.contacts || []).length ? v.contacts.map(contactLine).join('; ') : <span className="vfo-none">No person recorded</span>}</p>
                    <p className="vpb-visit__line vpb-visit__notes"><b>Notes:</b> {v.notes ? v.notes : <span className="vfo-none">No notes</span>}</p>
                    {v.outcome === 'follow_up' && (
                        <p className="vpb-visit__line"><b>Follow-up:</b> {v.followUpClosed ? 'Marked done by the office' : v.nextFollowUp ? `due ${dayIST(v.nextFollowUp)}` : 'no date set'}</p>
                    )}
                </>
            )}
            {v.status === 'skipped' && <p className="vpb-visit__line"><b>Skipped:</b> {v.skipReason || 'no reason given'}</p>}
            {(v.warnings || []).length > 0 && (
                <ul className="vpb-warn">{v.warnings.map((w, i) => <li key={i}>⚠ {w.text}</li>)}</ul>
            )}
            {(v.photoUrls || []).length > 0 && (
                <div className="vpb-photos">
                    {v.photoUrls.map((u, i) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt={`Card photo ${i + 1} from ${dayIST(v.date)}`} loading="lazy" /></a>
                    ))}
                </div>
            )}
            {v.office?.note && <p className="vpb-office"><b>Office note:</b> {v.office.note}</p>}
            <div className="vpb-visit__foot">
                {v.maps?.checkIn && <a href={v.maps.checkIn} target="_blank" rel="noreferrer">Check-in on the map</a>}
                <button type="button" className="vpb-link" onClick={onOpen}>Full details and office note</button>
            </div>
        </li>
    );
}
