'use client';
/**
 * One visit, from arriving to leaving.
 *
 * Planned: where it is, why the office wants the visit, and Check in (the
 * GPS is read on the tap; far from the place's pin, a reason is asked for).
 * In progress: four things to record, each ticked off as it is done: the
 * person met, their visiting card, notes and the outcome. A small running
 * clock sits under Check out, where the eye already is when leaving.
 * Quotes and invoices can be made from here. Check out needs an outcome and
 * lands on a small celebration with the next stop one tap away.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { ArrowLeft, Camera, Navigation, Phone, Trash2, X } from 'lucide-react';
import { useField } from '@/components/field/FieldShell';
import { api } from '@/components/field/api';
import { getFix, describeAccuracy } from '@/components/field/location';
import { sendOrQueue } from '@/components/field/queue';
import { shrinkPhoto } from '@/components/field/photo';
import Sheet from '@/components/field/Sheet';
import Celebrate from '@/components/field/Celebrate';
import { MAX_PHOTOS_PER_VISIT, MAX_CONTACTS_PER_VISIT } from '@/lib/cloud/field/constants';
import { timeIST, clock, metres, nowHHMM, formatMinutes, formatDistance, placeTypeOf, OUTCOMES, dayLabel, docAmount } from '@/components/field/fmt';

const OUTCOME_ICONS = { order: '🧾', follow_up: '📅', info: '💬', not_met: '🚪', not_interested: '✋' };
const SKIP_REASONS = ['Closed today', 'Person not available', 'Ran out of time', 'Moved to another day'];
const EMPTY_CONTACT = { name: '', designation: '', phone: '', email: '' };

function useTick(on) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!on) return undefined;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [on]);
    return now;
}

function Step({ done, title, hint, children }) {
    return (
        <section className={`vbf-card vbf-step${done ? ' is-done' : ''}`}>
            <h2 className="vbf-step__head">
                <span className="vbf-step__tick" aria-hidden="true">✓</span>
                {title}
                {hint && <span className="vbf-step__hint">{hint}</span>}
            </h2>
            {children}
        </section>
    );
}

function docStatus(d) {
    if (d.docType === 'Quote') return <span className="vbf-pill vbf-pill--done">Quote sent</span>;
    if (d.approval === 'pending' && d.status === 'draft') return <span className="vbf-pill vbf-pill--warn">Waiting for approval</span>;
    if (d.approval === 'sent_back' && d.status === 'draft') return <span className="vbf-pill vbf-pill--bad">Sent back</span>;
    if (d.status === 'cancelled') return <span className="vbf-pill vbf-pill--bad">Cancelled</span>;
    return <span className="vbf-pill vbf-pill--done">Issued</span>;
}

export default function FieldVisit() {
    const { id } = useParams();
    const router = useRouter();
    const { refresh } = useField();
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [form, setForm] = useState({ notes: '', contacts: [], outcome: '', nextFollowUp: '' });
    const [draft, setDraft] = useState(EMPTY_CONTACT);
    const [adding, setAdding] = useState(false);
    const [busy, setBusy] = useState('');
    const [sheet, setSheet] = useState(null);
    const [reason, setReason] = useState('');
    const [leftAt, setLeftAt] = useState('');
    const [done, setDone] = useState(null);
    const notesSaved = useRef('');

    const load = useCallback(async () => {
        const r = await api(`/api/cloud/field/visits/${id}`);
        if (!r.ok) { setError(r.data?.error || 'Could not open this visit.'); return; }
        const v = r.data.visit;
        setData(r.data);
        setForm({ notes: v.notes || '', contacts: v.contacts || [], outcome: v.outcome || '', nextFollowUp: v.nextFollowUp || '' });
        notesSaved.current = v.notes || '';
        setError('');
    }, [id]);

    useEffect(() => { load(); }, [load]);

    const visit = data?.visit;
    const live = visit?.status === 'in_progress';
    const now = useTick(live);

    async function save(patch) {
        const r = await api(`/api/cloud/field/visits/${id}`, { method: 'PATCH', body: patch });
        if (!r.ok) { toast.error(r.data?.error || 'Not saved.'); return false; }
        setData(d => ({ ...d, visit: r.data.visit }));
        return true;
    }

    // ── Check in ──────────────────────────────────────────────────────────
    async function checkIn(extra = {}, knownFix = null) {
        setBusy('in');
        let fix = knownFix;
        if (!fix && !extra.noFixReason) {
            const loc = await getFix();
            if (loc.error) { setBusy(''); setSheet({ kind: 'nofix', message: loc.message }); return; }
            fix = loc.fix;
        }
        const r = await sendOrQueue({ path: `/api/cloud/field/visits/${id}/check-in`, body: { fix, ...extra }, label: `Check in at ${visit.place?.name}`, visitId: id });
        setBusy('');
        if (r.queued) { toast('No signal. Your check-in is saved on the phone and will be sent.', { icon: '📶' }); return; }
        if (r.status === 409 && r.data?.code === 'reason_required') { setReason(''); setSheet({ kind: 'offsite', message: r.data.error, fix }); return; }
        if (r.status === 409 && r.data?.code === 'other_open') { setSheet({ kind: 'other', message: r.data.error, openId: r.data.openVisitId }); return; }
        if (!r.ok) { toast.error(r.data?.error || 'Could not check in.'); return; }
        setSheet(null);
        navigator.vibrate?.(40);
        toast.success(r.data.reopened ? `Your day is open again. Checked in at ${timeIST(r.data.visit?.checkIn?.at)}.` : r.data.pinned ? `Checked in. ${visit.place?.name} is now on the map.` : `Checked in at ${timeIST(r.data.visit?.checkIn?.at)}.`);
        refresh();
        load();
    }

    // ── Check out ─────────────────────────────────────────────────────────
    async function checkOut(typedLeftAt = '') {
        if (!form.outcome) { toast.error('Choose what came of the visit first.'); return; }
        setBusy('out');
        const loc = typedLeftAt ? {} : await getFix();
        const body = { fix: loc.fix || null, outcome: form.outcome, notes: form.notes, contacts: form.contacts, nextFollowUp: form.nextFollowUp || null, ...(typedLeftAt ? { leftAt: typedLeftAt } : {}) };
        const r = await sendOrQueue({ path: `/api/cloud/field/visits/${id}/check-out`, body, label: `Check out of ${visit.place?.name}`, visitId: id });
        setBusy('');
        if (r.queued) { toast('No signal. Your check-out is saved on the phone and will be sent.', { icon: '📶' }); return; }
        if (!r.ok) { toast.error(r.data?.error || 'Could not check out.'); return; }
        setSheet(null);
        navigator.vibrate?.([50, 40, 80]);
        setDone({ name: visit.place?.name, minutes: r.data.visit?.onSiteMin, summary: r.data.summary, next: r.data.next });
        refresh();
        load();
    }

    async function skip() {
        if (!reason.trim()) { toast.error('Say why the visit is skipped.'); return; }
        setBusy('skip');
        const r = await api(`/api/cloud/field/visits/${id}/skip`, { method: 'POST', body: { reason } });
        setBusy('');
        if (!r.ok) { toast.error(r.data?.error || 'Could not skip.'); return; }
        toast('Visit skipped. The office has been told.', { icon: '⏭' });
        refresh();
        router.push('/cloud/field');
    }

    // ── Details ───────────────────────────────────────────────────────────
    async function addContact(c) {
        if (!c.name.trim() && !c.phone.trim()) { toast.error('Add at least a name or a phone number.'); return; }
        const contacts = [...form.contacts, c].slice(0, MAX_CONTACTS_PER_VISIT);
        setForm(f => ({ ...f, contacts }));
        if (await save({ contacts })) { setDraft(EMPTY_CONTACT); setAdding(false); }
    }
    async function removeContact(i) {
        const contacts = form.contacts.filter((_, j) => j !== i);
        setForm(f => ({ ...f, contacts }));
        await save({ contacts });
    }
    async function pickOutcome(outcome) {
        setForm(f => ({ ...f, outcome }));
        await save({ outcome });
    }
    async function saveNotes() {
        if (form.notes === notesSaved.current) return;
        if (await save({ notes: form.notes })) notesSaved.current = form.notes;
    }

    async function addPhoto(e) {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setBusy('photo');
        try {
            const dataUrl = await shrinkPhoto(file);
            const r = await api(`/api/cloud/field/visits/${id}/photos`, { method: 'POST', body: { dataUrl } });
            if (!r.ok) toast.error(r.data?.error || 'The photo was not saved.');
            else { toast.success('Card saved.'); await load(); }
        } catch (err) {
            toast.error(err.message);
        } finally {
            setBusy('');
        }
    }
    async function removePhoto(photoId) {
        const r = await api(`/api/cloud/field/visits/${id}/photos?photoId=${photoId}`, { method: 'DELETE' });
        if (!r.ok) toast.error(r.data?.error || 'Could not remove it.');
        else load();
    }

    if (error) {
        return (
            <div className="vbf-empty">
                <span className="vbf-empty__icon" aria-hidden="true">🔎</span>
                <p>{error}</p>
                <Link href="/cloud/field" className="vbf-btn vbf-btn--primary">Back to today</Link>
            </div>
        );
    }
    if (!data) return <div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>;

    const place = data.place || {};
    const type = placeTypeOf(visit.place?.type);
    const editable = live || (visit.status === 'completed' && data.isToday);
    const planned = visit.status === 'planned';
    const ci = visit.checkIn;
    const leg = ci?.travel;
    const mustTypeLeft = live && !data.isToday;
    const known = (place.knownContacts || []).filter(k => !form.contacts.some(c => (c.phone && c.phone === k.phone) || c.name === k.name));

    return (
        <>
            <div className="vbf-top">
                <Link href="/cloud/field" className="vbf-icon-btn" aria-label="Back to today"><ArrowLeft size={20} aria-hidden="true" /></Link>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <h1 className="vbf-top__title">{visit.place?.name}</h1>
                    <p className="vbf-top__sub">{type.icon} {[type.label, visit.place?.area].filter(Boolean).join(' · ')}{data.isToday ? '' : ` · ${dayLabel(visit.date)}`}</p>
                </div>
            </div>

            {(live || visit.status === 'completed') && (
                <div className="vbf-facts">
                    {visit.status === 'completed' && <span className="vbf-fact">🕘 {timeIST(ci?.at)} to {timeIST(visit.checkOut?.at)} · {formatMinutes(visit.onSiteMin)}</span>}
                    {leg && Number.isFinite(leg.minutes) && (
                        <span className="vbf-fact">🚗 {formatMinutes(leg.minutes)}{Number.isFinite(leg.km) ? ` · ${formatDistance(leg.km)}` : ''} {leg.from === 'day_start' ? 'from your start' : 'from the last visit'}</span>
                    )}
                    {Number.isFinite(ci?.distanceM) && !ci?.offsite && <span className="vbf-fact">📍 {metres(ci.distanceM)} from the pin</span>}
                    {ci?.offsite && <span className="vbf-fact vbf-fact--warn">⚠ {metres(ci.distanceM)} away: {ci.offsiteReason}</span>}
                    {ci?.noFix && <span className="vbf-fact vbf-fact--warn">⚠ No location: {ci.noFixReason}</span>}
                    {visit.checkOut?.manual && <span className="vbf-fact vbf-fact--warn">Time left typed in</span>}
                    {visit.checkOut?.auto && <span className="vbf-fact vbf-fact--warn">Closed at end of day</span>}
                </div>
            )}

            {(planned || visit.status === 'skipped') && (
                <section className="vbf-card vbf-place">
                    {visit.purpose && (
                        <div className="vbf-purpose"><span className="vbf-purpose__label">From the office</span>{visit.purpose}</div>
                    )}
                    {(place.address || visit.place?.address) && <p className="vbf-place__addr">{place.address || visit.place?.address}</p>}
                    {place.contactPerson && <p className="vbf-muted">Contact: {place.contactPerson}</p>}
                    <div className="vbf-row">
                        {place.directions && <a className="vbf-btn" href={place.directions} target="_blank" rel="noopener noreferrer"><Navigation size={18} aria-hidden="true" /> Navigate</a>}
                        {place.phone && <a className="vbf-btn" href={`tel:${place.phone}`}><Phone size={18} aria-hidden="true" /> Call</a>}
                    </div>
                    {!place.pinned && planned && <p className="vbf-muted">📌 Not on the map yet. Your check-in here will pin it.</p>}
                </section>
            )}

            {visit.status === 'skipped' && (
                <div className="vbf-flag">⏭ Skipped{visit.skipReason ? `: ${visit.skipReason}` : ''}</div>
            )}

            {planned && data.isToday && (
                <div className="vbf-cta">
                    <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" onClick={() => checkIn()} disabled={busy === 'in'}>
                        {busy === 'in' ? 'Finding you…' : '📍 Check in'}
                    </button>
                    <button type="button" className="vbf-btn vbf-btn--quiet" onClick={() => { setReason(''); setSheet({ kind: 'skip' }); }}>Skip this visit</button>
                </div>
            )}
            {planned && !data.isToday && <div className="vbf-flag">This visit is planned for {dayLabel(visit.date, { long: true })}.</div>}

            {(live || visit.status === 'completed') && (
                <>
                    <Step done={form.contacts.length > 0} title="Person met" hint={form.contacts.length ? `${form.contacts.length}` : 'Who did you meet?'}>
                        {form.contacts.map((c, i) => (
                            <div key={`${c.name}-${c.phone}-${i}`} className="vbf-contact">
                                <div className="vbf-contact__main">
                                    <span className="vbf-contact__name">{c.name || c.phone}</span>
                                    <span className="vbf-contact__meta">{[c.designation, c.phone, c.email].filter(Boolean).join(' · ')}</span>
                                </div>
                                {editable && <button type="button" className="vbf-icon-btn" onClick={() => removeContact(i)} aria-label={`Remove ${c.name || c.phone}`}><X size={18} aria-hidden="true" /></button>}
                            </div>
                        ))}
                        {editable && known.length > 0 && !adding && (
                            <div className="vbf-row">
                                {known.slice(0, 4).map(k => (
                                    <button key={`${k.name}-${k.phone}`} type="button" className="vbf-chip" onClick={() => addContact(k)}>+ {k.name}{k.designation ? ` (${k.designation})` : ''}</button>
                                ))}
                            </div>
                        )}
                        {editable && form.contacts.length < MAX_CONTACTS_PER_VISIT && (adding ? (
                            <form className="vbf-step" onSubmit={e => { e.preventDefault(); addContact(draft); }}>
                                <div className="vbf-grid2">
                                    <label className="vbf-field"><span className="vbf-label">Name</span><input className="vbf-input" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} autoComplete="off" /></label>
                                    <label className="vbf-field"><span className="vbf-label">Designation</span><input className="vbf-input" value={draft.designation} onChange={e => setDraft({ ...draft, designation: e.target.value })} placeholder="Purchase manager" /></label>
                                </div>
                                <div className="vbf-grid2">
                                    <label className="vbf-field"><span className="vbf-label">Phone</span><input className="vbf-input" inputMode="tel" value={draft.phone} onChange={e => setDraft({ ...draft, phone: e.target.value })} /></label>
                                    <label className="vbf-field"><span className="vbf-label">Email</span><input className="vbf-input" type="email" inputMode="email" value={draft.email} onChange={e => setDraft({ ...draft, email: e.target.value })} /></label>
                                </div>
                                <div className="vbf-row">
                                    <button type="submit" className="vbf-btn vbf-btn--primary">Add person</button>
                                    <button type="button" className="vbf-btn vbf-btn--ghost" onClick={() => { setAdding(false); setDraft(EMPTY_CONTACT); }}>Cancel</button>
                                </div>
                            </form>
                        ) : (
                            <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setAdding(true)}>+ Add the person you met</button>
                        ))}
                    </Step>

                    <Step done={visit.photos.length > 0} title="Visiting card" hint={visit.photos.length ? `${visit.photos.length} photo${visit.photos.length === 1 ? '' : 's'}` : 'Optional'}>
                        <div className="vbf-photos">
                            {visit.photos.map(pid => (
                                <div key={pid} className="vbf-photo">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={`/api/cloud/field/media/${pid}`} alt="Visiting card" loading="lazy" />
                                    {editable && <button type="button" className="vbf-photo__del" onClick={() => removePhoto(pid)} aria-label="Remove this photo"><Trash2 size={16} aria-hidden="true" /></button>}
                                </div>
                            ))}
                            {editable && visit.photos.length < MAX_PHOTOS_PER_VISIT && (
                                <label className="vbf-photo-add" style={{ position: 'relative' }}>
                                    <Camera size={22} aria-hidden="true" />
                                    {busy === 'photo' ? 'Saving…' : 'Take photo'}
                                    <input type="file" accept="image/*" capture="environment" onChange={addPhoto} disabled={busy === 'photo'} />
                                </label>
                            )}
                        </div>
                    </Step>

                    <Step done={!!form.notes.trim()} title="Notes" hint={form.notes.trim() ? '' : 'What was discussed?'}>
                        <textarea
                            className="vbf-textarea"
                            value={form.notes}
                            readOnly={!editable}
                            onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                            onBlur={saveNotes}
                            placeholder="Products discussed, stock they need, prices asked about…"
                            aria-label="Notes"
                        />
                    </Step>

                    <Step done={!!form.outcome} title="Outcome" hint={form.outcome ? '' : 'Needed to check out'}>
                        <div className="vbf-outcomes" role="radiogroup" aria-label="Outcome">
                            {OUTCOMES.map(o => (
                                <button key={o.key} type="button" role="radio" aria-checked={form.outcome === o.key} disabled={!editable}
                                    className={`vbf-chip${form.outcome === o.key ? ' is-active' : ''}`} onClick={() => pickOutcome(o.key)}>
                                    <span aria-hidden="true">{OUTCOME_ICONS[o.key]}</span> {o.label}
                                </button>
                            ))}
                        </div>
                        {form.outcome === 'follow_up' && (
                            <label className="vbf-field"><span className="vbf-label">Follow up on</span>
                                <input className="vbf-input" type="date" value={form.nextFollowUp || ''} disabled={!editable}
                                    onChange={e => { const v = e.target.value; setForm(f => ({ ...f, nextFollowUp: v })); save({ nextFollowUp: v || null }); }} />
                            </label>
                        )}
                    </Step>

                    <section className="vbf-card">
                        <h2 className="vbf-card__title">🧾 Quotes and invoices</h2>
                        {data.documents.length === 0 && <p className="vbf-muted">Nothing made here yet.</p>}
                        {data.documents.map(d => (
                            <div key={d._id} className="vbf-doc" style={{ padding: 12 }}>
                                <div className="vbf-doc__top">
                                    <div>
                                        <div className="vbf-doc__num">{d.docNumber || (d.docType === 'Invoice' ? 'Invoice' : 'Quote')}</div>
                                        {docStatus(d)}
                                    </div>
                                    <span className="vbf-doc__amt">{docAmount(d)}</span>
                                </div>
                                {d.sentBackNote && d.approval === 'sent_back' && <p className="vbf-doc__note">{d.sentBackNote}</p>}
                                {d.link && <a className="vbf-btn vbf-btn--sm" href={d.link} target="_blank" rel="noopener noreferrer">Open</a>}
                            </div>
                        ))}
                        {data.isToday && visit.clientId && (
                            <div className="vbf-row">
                                <Link className="vbf-btn" href={`/cloud/field/sell/new?type=Quote&client=${visit.clientId}&visit=${visit._id}`}>📝 Make quote</Link>
                                <Link className="vbf-btn" href={`/cloud/field/sell/new?type=Invoice&client=${visit.clientId}&visit=${visit._id}`}>🧾 Make invoice</Link>
                            </div>
                        )}
                    </section>
                </>
            )}

            {live && (
                <div className="vbf-cta">
                    {mustTypeLeft ? (
                        <button type="button" className="vbf-btn vbf-btn--success vbf-btn--lg vbf-btn--block" disabled={!form.outcome} onClick={() => { setLeftAt(''); setSheet({ kind: 'left' }); }}>
                            ✅ Check out (enter when you left)
                        </button>
                    ) : (
                        <button type="button" className="vbf-btn vbf-btn--success vbf-btn--lg vbf-btn--block" disabled={!form.outcome || busy === 'out'} onClick={() => checkOut()}>
                            {busy === 'out' ? 'Checking out…' : '✅ Check out'}
                        </button>
                    )}
                    <p className="vbf-onsite" role="timer" aria-live="off">
                        <span className="vbf-onsite__dot" aria-hidden="true" />
                        On site <span className="vbf-onsite__clock">{clock(ci?.at, now)}</span>
                        <span className="vbf-onsite__since">since {timeIST(ci?.at)}</span>
                    </p>
                    {!form.outcome && <p className="vbf-cta__hint">Choose an outcome above to check out.</p>}
                    {form.outcome && !mustTypeLeft && (
                        <button type="button" className="vbf-btn vbf-btn--quiet" onClick={() => { setLeftAt(nowHHMM()); setSheet({ kind: 'left' }); }}>Left already? Enter the time you left</button>
                    )}
                </div>
            )}

            {sheet?.kind === 'offsite' && (
                <Sheet title="You seem far from this place" icon="📍" onClose={() => setSheet(null)}>
                    <p className="vbf-sheet__text">{sheet.message} {sheet.fix?.accuracy ? `Your GPS is ${describeAccuracy(sheet.fix.accuracy)}.` : ''}</p>
                    <p className="vbf-sheet__text">You can still check in. Say why, and the office will see it with the visit.</p>
                    <input className="vbf-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Met them at their other branch" aria-label="Reason" />
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" disabled={!reason.trim() || busy === 'in'} onClick={() => checkIn({ offsiteReason: reason }, sheet.fix)}>Check in anyway</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => { setSheet(null); checkIn(); }}>Try the GPS again</button>
                    </div>
                </Sheet>
            )}
            {sheet?.kind === 'nofix' && (
                <Sheet title="Location not found" icon="📡" onClose={() => setSheet(null)}>
                    <p className="vbf-sheet__text">{sheet.message}</p>
                    <input className="vbf-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Why check in without location?" aria-label="Reason" />
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" onClick={() => { setSheet(null); checkIn(); }}>Try again</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" disabled={!reason.trim()} onClick={() => checkIn({ noFixReason: reason })}>Check in without location</button>
                    </div>
                </Sheet>
            )}
            {sheet?.kind === 'other' && (
                <Sheet title="Still checked in elsewhere" icon="⏳" onClose={() => setSheet(null)}>
                    <p className="vbf-sheet__text">{sheet.message}</p>
                    <div className="vbf-sheet__actions">
                        <Link className="vbf-btn vbf-btn--primary vbf-btn--block" href={`/cloud/field/visit/${sheet.openId}`} onClick={() => setSheet(null)}>Go to that visit</Link>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setSheet(null)}>Close</button>
                    </div>
                </Sheet>
            )}
            {sheet?.kind === 'skip' && (
                <Sheet title="Skip this visit?" icon="⏭" onClose={() => setSheet(null)}>
                    <p className="vbf-sheet__text">The office will see the reason.</p>
                    <div className="vbf-row">
                        {SKIP_REASONS.map(r => <button key={r} type="button" className={`vbf-chip${reason === r ? ' is-active' : ''}`} onClick={() => setReason(r)}>{r}</button>)}
                    </div>
                    <input className="vbf-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Or type a reason" aria-label="Reason" />
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" disabled={!reason.trim() || busy === 'skip'} onClick={skip}>Skip visit</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setSheet(null)}>Keep it</button>
                    </div>
                </Sheet>
            )}
            {sheet?.kind === 'left' && (
                <Sheet title="When did you leave?" icon="🕐" onClose={() => setSheet(null)}>
                    <p className="vbf-sheet__text">
                        {mustTypeLeft ? `This visit was on ${dayLabel(visit.date, { long: true })} and was never checked out.` : 'Forgot to check out when you left? Enter the time.'}
                        {' '}It is marked as typed in.
                    </p>
                    <input className="vbf-input" type="time" value={leftAt} onChange={e => setLeftAt(e.target.value)} aria-label="Time you left" />
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--success vbf-btn--block" disabled={!leftAt || busy === 'out'} onClick={() => checkOut(leftAt)}>Check out at {leftAt || '…'}</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setSheet(null)}>Cancel</button>
                    </div>
                </Sheet>
            )}

            {done && (
                <Celebrate
                    title={`${done.name} done`}
                    sub={[Number.isFinite(done.minutes) ? `${formatMinutes(done.minutes)} on site` : '', done.summary ? `${done.summary.done} of ${done.summary.total} today` : ''].filter(Boolean).join(' · ')}
                >
                    {done.next ? (
                        <>
                            <Link className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--on-dark" href={`/cloud/field/visit/${done.next._id}`} onClick={() => setDone(null)}>
                                Next: {done.next.place?.name} →
                            </Link>
                            <Link className="vbf-btn vbf-btn--ghost vbf-btn--on-dark" href="/cloud/field" onClick={() => setDone(null)}>Back to today</Link>
                        </>
                    ) : (
                        <Link className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--on-dark" href="/cloud/field" onClick={() => setDone(null)}>Back to today</Link>
                    )}
                </Celebrate>
            )}
        </>
    );
}
