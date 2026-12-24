'use client';
/**
 * Live: the field rep's day as it happens. Where they are now and since when,
 * where they go next, how far through the plan they are, and every stop of
 * the day in order with what it found: who was met, their numbers, notes,
 * outcome, card photos, quotes and invoices, time on site and the travel in.
 * Refreshes itself every 30 seconds (MobileShell).
 */
import { useState } from 'react';
import Link from 'next/link';
import { Phone, Map as MapIcon, ChevronDown, FileText, Navigation } from 'lucide-react';
import ProgressRing from '@/components/field/ProgressRing';
import { useMobile } from '@/components/mobile/MobileShell';
import Photo from '@/components/mobile/Photo';
import { DateBar, RepPicker, StatusPill, whereNow, pickEntry } from '@/components/mobile/parts';
import { istDayKey, directionsLink } from '@/lib/cloud/field/geo';
import { timeIST, formatMinutes, formatDistance, enteredLine, formatRupees, placeTypeOf, outcomeLabel, shortAddress, dayLabel } from '@/components/field/fmt';

const telOf = (p) => String(p || '').replace(/[^\d+]/g, '');

function Hero({ entry, isToday, isFuture }) {
    const w = whereNow(entry, isToday, isFuture);
    const s = entry.summary;
    const total = s.total - s.skipped;
    return (
        <section className="vbf-hero vbm-hero" aria-label={`${entry.rep.name} now`}>
            <div className="vbf-hero__top">
                <div>
                    <p className="vbm-hero__who">{entry.rep.name}{entry.rep.designation ? ` · ${entry.rep.designation}` : ''}</p>
                    <h1 className="vbm-hero__title"><span aria-hidden="true">{w.icon}</span> {w.title}</h1>
                    <p className="vbm-hero__sub">{w.live && isToday && <span className="vbm-livedot" aria-hidden="true" />}{w.sub}</p>
                </div>
                {entry.rep.phone && <a className="vbf-icon-btn" href={`tel:${telOf(entry.rep.phone)}`} aria-label={`Call ${entry.rep.name}`}><Phone size={20} aria-hidden="true" /></a>}
            </div>
            <div className="vbf-hero__body">
                <ProgressRing done={s.done} total={total} />
                <dl className="vbm-hero__facts">
                    <div><dt>Started</dt><dd>{s.startAt ? timeIST(s.startAt) : '-'}</dd></div>
                    <div><dt>On site</dt><dd>{formatMinutes(s.onSiteMin)}</dd></div>
                    <div><dt>Travel</dt><dd>{s.travelMin ? `${formatMinutes(s.travelMin)}${s.km ? ` · ${formatDistance(s.km)}` : ''}` : '-'}</dd></div>
                    <div><dt>Orders</dt><dd>{s.ordersCount ? `${s.ordersCount} · ${formatRupees(s.ordersValue)}` : '-'}</dd></div>
                </dl>
            </div>
            {enteredLine(s, entry.rep.name) && <p className="vbm-hero__note">🛣 {enteredLine(s, entry.rep.name)}</p>}
            {(s.skipped > 0 || s.offsite > 0) && (
                <p className="vbm-hero__note">{[s.skipped ? `${s.skipped} skipped` : '', s.offsite ? `${s.offsite} checked in away from the pin` : ''].filter(Boolean).join(' · ')}</p>
            )}
        </section>
    );
}

function NextUp({ entry }) {
    const v = entry.visits.find(x => x.status === 'in_progress') || entry.visits.find(x => x.status === 'planned');
    if (!v) return null;
    const here = v.status === 'in_progress';
    const left = entry.visits.filter(x => x.status === 'planned').length;
    const nav = directionsLink(v.place);
    return (
        <section className="vbf-card vbm-next" aria-label={here ? 'Visiting now' : 'Next stop'}>
            <p className="vbm-next__label">{here ? 'Visiting now' : 'Next stop'} · {left} still to visit</p>
            <h2 className="vbm-next__name">{placeTypeOf(v.place?.type).icon} {v.place?.name}</h2>
            <p className="vbf-muted">{[placeTypeOf(v.place?.type).label, v.place?.area].filter(Boolean).join(' · ')}</p>
            {v.purpose && <p className="vbf-stop__purpose">📝 {v.purpose}</p>}
            <div className="vbf-row">
                <Link className="vbf-btn vbf-btn--sm" href={`/cloud/mobile/map?stop=${v._id}`}><MapIcon size={16} aria-hidden="true" /> On the map</Link>
                {nav && <a className="vbf-btn vbf-btn--sm" href={nav} target="_blank" rel="noopener noreferrer"><Navigation size={16} aria-hidden="true" /> Directions</a>}
                {v.place?.phone && <a className="vbf-btn vbf-btn--sm" href={`tel:${telOf(v.place.phone)}`}><Phone size={16} aria-hidden="true" /> Call</a>}
            </div>
        </section>
    );
}

function Stop({ v, n, details, open, onToggle }) {
    const t = placeTypeOf(v.place?.type);
    const d = details || {};
    const leg = v.checkIn?.travel;
    const contacts = v.contacts || [];
    const phone = d.place?.phone || v.place?.phone;
    return (
        <li className={`vbm-stop vbm-stop--${v.status}${open ? ' is-open' : ''}`}>
            <button type="button" className="vbm-stop__head" onClick={onToggle} aria-expanded={open}>
                <span className={`vbf-pin vbf-pin--${v.status} vbf-pin--inline`} aria-hidden="true">{v.status === 'completed' ? '✓' : n}</span>
                <span className="vbm-stop__main">
                    <span className="vbm-stop__name">{t.icon} {v.place?.name}</span>
                    <span className="vbm-stop__meta">
                        {v.status === 'completed' && `${timeIST(v.checkIn?.at)} to ${timeIST(v.checkOut?.at)} · ${formatMinutes(v.onSiteMin)}`}
                        {v.status === 'in_progress' && `In since ${timeIST(v.checkIn?.at)}`}
                        {v.status === 'skipped' && (v.skipReason ? `Skipped: ${v.skipReason}` : 'Skipped')}
                        {v.status === 'planned' && [t.label, v.place?.area].filter(Boolean).join(' · ')}
                    </span>
                    {v.outcome && <span className="vbm-stop__outcome">{outcomeLabel(v.outcome)}{contacts.length ? ` · met ${contacts.map(c => c.name).filter(Boolean).join(', ')}` : ''}</span>}
                </span>
                <ChevronDown size={18} className="vbm-stop__chev" aria-hidden="true" />
            </button>
            {open && (
                <div className="vbm-stop__body">
                    <div className="vbf-row"><StatusPill v={v} />{v.planned === false && <span className="vbf-pill">Added on the day</span>}{v.checkIn?.offsite && <span className="vbf-pill vbf-pill--warn">Away from the pin</span>}</div>
                    {leg && Number.isFinite(leg.minutes) && (
                        <p className="vbm-leg">🛵 {formatMinutes(leg.minutes)}{Number.isFinite(leg.km) && leg.km > 0 ? `, ${formatDistance(leg.km)} in a straight line` : ''} {leg.from === 'day_start' ? 'from the start of the day' : 'from the previous stop'}</p>
                    )}
                    {v.purpose && <p className="vbf-stop__purpose">📝 Plan: {v.purpose}</p>}
                    {v.checkIn?.offsiteReason && <p className="vbm-warn">Checked in {formatDistance((v.checkIn.distanceM || 0) / 1000)} from the pin: “{v.checkIn.offsiteReason}”</p>}
                    {v.notes && <div className="vbm-notes"><p className="vbm-k">Notes</p><p>{v.notes}</p></div>}
                    {contacts.length > 0 && (
                        <div>
                            <p className="vbm-k">People met</p>
                            <ul className="vbm-people">
                                {contacts.map((c, i) => (
                                    <li key={i}>
                                        <span><strong>{c.name || 'Unnamed'}</strong>{c.designation ? `, ${c.designation}` : ''}{c.email ? <><br /><span className="vbf-muted">{c.email}</span></> : null}</span>
                                        {c.phone && <a className="vbf-btn vbf-btn--sm" href={`tel:${telOf(c.phone)}`}><Phone size={15} aria-hidden="true" /> {c.phone}</a>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {v.nextFollowUp && <p className="vbm-follow">🔁 Follow up on {dayLabel(v.nextFollowUp)}</p>}
                    {d.photos?.length > 0 && (
                        <div className="vbm-photos">
                            {d.photos.map(src => (
                                <Photo key={src} src={src} alt={`Card photo from ${v.place?.name}`} />
                            ))}
                        </div>
                    )}
                    {d.documents?.length > 0 && (
                        <ul className="vbm-docs">
                            {d.documents.map(doc => (
                                <li key={doc._id}>
                                    <a href={`/api/cloud/documents/${doc._id}/pdf`} target="_blank" rel="noopener noreferrer"><FileText size={16} aria-hidden="true" /> {doc.docType} {doc.docNumber || '(draft)'}</a>
                                    <span>{doc.approval === 'pending' ? 'Waiting for approval' : ''} {formatRupees(doc.grandTotal)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="vbm-place">
                        {(d.place?.address || v.place?.address) && <p>📍 {shortAddress(d.place?.address || v.place?.address)}</p>}
                        <div className="vbf-row">
                            {phone && <a className="vbf-btn vbf-btn--sm" href={`tel:${telOf(phone)}`}><Phone size={15} aria-hidden="true" /> {phone}</a>}
                            {d.maps?.checkIn && <a className="vbf-btn vbf-btn--sm" href={d.maps.checkIn} target="_blank" rel="noopener noreferrer">Check-in spot</a>}
                            {v.clientId && <Link className="vbf-btn vbf-btn--sm" href={`/cloud/mobile/more/place/${v.clientId}`}>Place history</Link>}
                        </div>
                    </div>
                    {d.history?.length > 0 && (
                        <div>
                            <p className="vbm-k">Earlier visits here</p>
                            <ul className="vbm-history">
                                {d.history.slice(0, 3).map(h => (
                                    <li key={h.visitId}><strong>{dayLabel(h.date)}</strong> · {h.status === 'skipped' ? 'skipped' : (outcomeLabel(h.outcome) || h.status)}{h.notes ? `: ${h.notes.slice(0, 120)}` : ''}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
        </li>
    );
}

export default function LivePage() {
    const { board, date, user } = useMobile();
    const [repId, setRepId] = useState(null);
    const [openId, setOpenId] = useState(null);
    const isToday = date === istDayKey();
    const entry = pickEntry(board.data, repId);

    return (
        <>
            <header className="vbm-top">
                <div>
                    <p className="vbm-top__brand">VelBiz · {user?.businessName || 'Field'}</p>
                    <h1 className="vbm-top__title">Field team</h1>
                </div>
                {board.at && <p className="vbm-top__updated" aria-live="polite">{isToday ? 'Live · ' : ''}updated {timeIST(board.at)}</p>}
            </header>
            <DateBar />
            {board.status === 'error' && <p className="vbm-error" role="alert">{board.error}</p>}
            {!board.data && board.status !== 'error' && <div className="vbm-skeleton" aria-busy="true"><div /><div /><div /></div>}
            {board.data && !entry && (
                <div className="vbf-empty"><div className="vbf-empty__icon" aria-hidden="true">👥</div><p>No field reps yet. Give an employee a Field sales login from HR, Employees.</p></div>
            )}
            {board.data && entry && (
                <>
                    <RepPicker entries={board.data.board} repId={entry.rep.employeeId} onPick={setRepId} />
                    <Hero entry={entry} isToday={isToday} isFuture={date > istDayKey()} />
                    {isToday && <NextUp entry={entry} />}
                    {entry.visits.length > 0 && (
                        <section aria-labelledby="vbm-day-title">
                            <div className="vbf-section-head">
                                <h2 id="vbm-day-title" className="vbf-section-title">The day, stop by stop</h2>
                                <Link className="vbf-btn vbf-btn--sm vbf-btn--ghost" href="/cloud/mobile/map"><MapIcon size={16} aria-hidden="true" /> Map</Link>
                            </div>
                            <ol className="vbm-stops">
                                {entry.visits.map((v, i) => (
                                    <Stop key={v._id} v={v} n={i + 1} details={board.details[v._id]} open={openId === v._id} onToggle={() => setOpenId(id => (id === v._id ? null : v._id))} />
                                ))}
                            </ol>
                        </section>
                    )}
                </>
            )}
        </>
    );
}
