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
 *
 * Finished: the same four things stay open, on any day, but nothing is saved
 * as it is typed. A bar appears as soon as something differs from what was
 * saved, with "Save changes" (and "Undo"); saving confirms with the time. A
 * visit still being recorded keeps saving as it goes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { ArrowLeft, Camera, Navigation, Phone, Trash2, X } from 'lucide-react';
import { useField } from '@/components/field/FieldShell';
import { api } from '@/components/field/api';
import { getFix, describeAccuracy } from '@/components/field/location';
import { sendOrQueue, enqueue, isQueued } from '@/components/field/queue';
import { cachedDay, cachedVisit, saveVisit, phoneDayKey } from '@/components/field/cache';
import { directionsLink } from '@/lib/cloud/field/geo';
import { shrinkPhoto } from '@/components/field/photo';
import Sheet from '@/components/field/Sheet';
import Celebrate from '@/components/field/Celebrate';
import ShareButtons from '@/components/field/ShareButtons';
import { MAX_PHOTOS_PER_VISIT, MAX_CONTACTS_PER_VISIT } from '@/lib/cloud/field/constants';
import { timeIST, clock, metres, nowHHMM, formatMinutes, formatDistance, placeTypeOf, OUTCOMES, dayLabel, docAmount, outcomeLabel } from '@/components/field/fmt';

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

/** A visit screen drawn from the plan kept on the phone, before the server answers (cache.js). */
function fromKeptPlan(userId, id) {
    const v = cachedVisit(userId, id);
    if (!v) return null;
    return {
        visit: v,
        place: { name: v.place?.name || '', phone: v.place?.phone || '', contactPerson: '', address: v.place?.address || '', area: v.place?.area || '', pinned: !!v.place?.pin, directions: directionsLink(v.place || {}), knownContacts: [] },
        documents: [],
        isToday: v.date === phoneDayKey(),
        partial: true,
    };
}
const formOf = (v) => ({ notes: v?.notes || '', contacts: v?.contacts || [], outcome: v?.outcome || '', nextFollowUp: v?.nextFollowUp || '' });

export default function FieldVisit() {
    const { id } = useParams();
    const router = useRouter();
    const { me, refresh } = useField();
    const userId = me?.user?.id || '';
    const [data, setData] = useState(() => fromKeptPlan(userId, id));
    const [error, setError] = useState('');
    const [form, setForm] = useState(() => formOf(data?.visit));
    const [draft, setDraft] = useState(EMPTY_CONTACT);
    const [adding, setAdding] = useState(false);
    const [busy, setBusy] = useState('');
    const [sheet, setSheet] = useState(null);
    const [reason, setReason] = useState('');
    const [leftAt, setLeftAt] = useState('');
    const [done, setDone] = useState(null);
    // The check-in's location, read after the tap: null, or { state: 'locating' | 'nofix' | 'queued' | 'error', message? }.
    const [loc, setLoc] = useState(null);
    const notesSaved = useRef(data?.visit?.notes || '');
    const shown = useRef(data);
    useEffect(() => { shown.current = data; }, [data]);
    // Fields the rep changed on this screen: the server's copy does not overwrite them.
    const edited = useRef(new Set());

    const keep = useCallback((visit) => {
        if (!visit) return;
        setData(d => (d ? { ...d, visit } : d));
        saveVisit(userId, visit);
    }, [userId]);

    const load = useCallback(async () => {
        const r = await api(`/api/cloud/field/visits/${id}`);
        if (!r.ok) {
            // No signal with the visit on screen from the kept plan: carry on.
            if (!(r.offline && shown.current)) setError(r.data?.error || 'Could not open this visit.');
            return;
        }
        const v = r.data.visit;
        setData(r.data);
        setForm(f => {
            const server = formOf(v);
            const out = { ...server };
            for (const k of edited.current) out[k] = f[k];
            return out;
        });
        if (!edited.current.has('notes')) notesSaved.current = v.notes || '';
        saveVisit(userId, v);
        setError('');
    }, [id, userId]);

    useEffect(() => { load(); }, [load]);

    const visit = data?.visit;
    const live = visit?.status === 'in_progress';
    const now = useTick(live);
    // A finished visit is changed on the screen first and saved with one tap.
    const finished = visit?.status === 'completed';
    const [saving, setSaving] = useState(false);
    const [allEarlier, setAllEarlier] = useState(false);
    const dirty = finished && (() => {
        const kept = formOf(visit);
        return form.notes !== kept.notes || form.outcome !== kept.outcome || (form.nextFollowUp || '') !== (kept.nextFollowUp || '')
            || JSON.stringify(form.contacts) !== JSON.stringify(kept.contacts);
    })();

    async function save(patch) {
        // A finished visit waits for "Save changes".
        if (data?.visit?.status === 'completed') return true;
        const r = await api(`/api/cloud/field/visits/${id}`, { method: 'PATCH', body: patch });
        if (!r.ok) { toast.error(r.data?.error || 'Not saved.'); return false; }
        keep(r.data.visit);
        return true;
    }

    // ── Check in ──────────────────────────────────────────────────────────
    // Two steps, so the rep is never kept waiting on the GPS: the tap opens
    // the visit at once (the server records the time), then the location is
    // read and sent in the background (locate below). Far from the place, or
    // no GPS, is asked about afterwards, without holding up the visit.
    async function checkIn() {
        if (busy) return;
        const openElsewhere = cachedDay(userId)?.visits?.find(v => v.status === 'in_progress' && v._id !== id);
        if (openElsewhere) { setSheet({ kind: 'other', message: `Check out of ${openElsewhere.place?.name || 'your current visit'} first.`, openId: openElsewhere._id }); return; }
        const before = data;
        const tappedAt = new Date().toISOString();
        setBusy('in');
        setData(d => ({ ...d, visit: { ...d.visit, status: 'in_progress', checkIn: { at: tappedAt, fixPending: true } } }));
        setLoc({ state: 'locating' });
        navigator.vibrate?.(40);
        const path = `/api/cloud/field/visits/${id}/check-in`;
        const r = await sendOrQueue({ path, body: { fixLater: true, deviceAt: tappedAt }, label: `Check in at ${visit.place?.name}`, visitId: id });
        setBusy('');
        if (r.queued) {
            toast('No signal. Your check-in is saved on the phone and will be sent.', { icon: '📶' });
            locate({ afterQueued: true });
            return;
        }
        if (!r.ok) {
            setData(before);
            setLoc(null);
            if (r.status === 409 && r.data?.code === 'other_open') { setSheet({ kind: 'other', message: r.data.error, openId: r.data.openVisitId }); return; }
            toast.error(r.data?.error || 'Could not check in.');
            return;
        }
        keep(r.data.visit);
        if (r.data.reopened) toast.success(`Your day is open again. Checked in at ${timeIST(r.data.visit?.checkIn?.at)}.`);
        refresh();
        // An older server takes no fixLater and has already judged... nothing:
        // it answers 400 fix_required, handled above as an error.
        locate();
    }

    async function locate({ afterQueued = false } = {}) {
        setLoc({ state: 'locating' });
        const g = await getFix();
        if (g.error) { setLoc({ state: 'nofix', message: g.message }); return; }
        const path = `/api/cloud/field/visits/${id}/check-in/location`;
        const label = `Location for ${visit?.place?.name || 'the check-in'}`;
        const send = afterQueued || isQueued(`/api/cloud/field/visits/${id}/check-in`) ? enqueue : sendOrQueue;
        const r = await send({ path, body: { fix: g.fix }, label, visitId: id });
        if (r.queued) { setLoc({ state: 'queued' }); return; }
        if (!r.ok) { setLoc({ state: 'error', message: r.data?.error || 'The location was not saved.' }); return; }
        keep(r.data.visit);
        setLoc(null);
        if (r.data.pinned) toast.success(`${visit?.place?.name} is now on the map.`);
        if (r.data.needsReason) { setReason(''); setSheet({ kind: 'offsite', distanceM: r.data.distanceM, accuracy: g.fix.accuracy }); }
    }

    async function sendLocationNote(body) {
        setBusy('note');
        const r = await sendOrQueue({ path: `/api/cloud/field/visits/${id}/check-in/location`, body, label: `Reason for ${visit?.place?.name}`, visitId: id });
        setBusy('');
        if (r.queued) { setSheet(null); setLoc(null); toast('No signal. The reason is saved on the phone and will be sent.', { icon: '📶' }); return; }
        if (!r.ok) { toast.error(r.data?.error || 'Not saved.'); return; }
        keep(r.data.visit);
        setSheet(null);
        setLoc(null);
        toast.success('Saved. The office will see it with the visit.');
    }

    // ── Check out ─────────────────────────────────────────────────────────
    // The same two steps: the celebration and the next stop show at once,
    // worked out from the plan on the phone; the server's figures replace
    // them when they come, and the location follows in the background.
    async function checkOut(typedLeftAt = '') {
        if (!form.outcome) { toast.error('Choose what came of the visit first.'); return; }
        if (busy === 'out') return;
        const before = data;
        const tappedAt = new Date().toISOString();
        const leftAtIso = typedLeftAt ? new Date(`${visit.date}T${typedLeftAt}:00+05:30`).toISOString() : tappedAt;
        const minutes = visit.checkIn?.at ? Math.max(0, Math.round((Date.parse(leftAtIso) - Date.parse(visit.checkIn.at)) / 60000)) : null;
        const kept = cachedDay(userId)?.visits || [];
        const next = kept.find(v => v.status === 'planned' && v._id !== id) || null;
        const doneCount = kept.filter(v => v.status === 'completed' && v._id !== id).length + 1;
        setBusy('out');
        setSheet(null);
        const closed = { ...visit, ...form, status: 'completed', checkOut: { at: leftAtIso, manual: !!typedLeftAt, fixPending: !typedLeftAt }, onSiteMin: minutes };
        keep(closed);
        navigator.vibrate?.([50, 40, 80]);
        setDone({ name: visit.place?.name, minutes, summary: kept.length ? { done: doneCount, total: kept.length } : null, next });

        const path = `/api/cloud/field/visits/${id}/check-out`;
        const body = { fixLater: !typedLeftAt, deviceAt: tappedAt, outcome: form.outcome, notes: form.notes, contacts: form.contacts, nextFollowUp: form.nextFollowUp || null, ...(typedLeftAt ? { leftAt: typedLeftAt } : {}) };
        const r = await sendOrQueue({ path, body, label: `Check out of ${visit.place?.name}`, visitId: id });
        setBusy('');
        if (r.queued) {
            toast('No signal. Your check-out is saved on the phone and will be sent.', { icon: '📶' });
            if (!typedLeftAt) locateOut(true);
            return;
        }
        if (!r.ok) {
            setDone(null);
            setData(before);
            saveVisit(userId, before.visit);
            toast.error(r.data?.error || 'Could not check out.');
            return;
        }
        keep(r.data.visit);
        setDone(d => (d ? { ...d, minutes: r.data.visit?.onSiteMin ?? d.minutes, summary: r.data.summary || d.summary, next: r.data.next ?? null } : d));
        refresh();
        if (!typedLeftAt) locateOut(false);
    }

    async function locateOut(afterQueued) {
        const g = await getFix();
        if (g.error) return; // The check-out stands; the board notes its location never came.
        const send = afterQueued ? enqueue : sendOrQueue;
        const r = await send({ path: `/api/cloud/field/visits/${id}/check-out/location`, body: { fix: g.fix }, label: `Location for leaving ${visit?.place?.name || 'the visit'}`, visitId: id });
        if (r.ok) saveVisit(userId, r.data.visit);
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
    async function saveChanges() {
        if (!dirty || saving) return;
        if (!form.outcome) { toast.error('Choose what came of the visit.'); return; }
        setSaving(true);
        const r = await api(`/api/cloud/field/visits/${id}`, { method: 'PATCH', body: { notes: form.notes, contacts: form.contacts, outcome: form.outcome, nextFollowUp: form.nextFollowUp || null } });
        setSaving(false);
        if (!r.ok) { toast.error(r.offline ? 'No signal. Your changes are still here: try again when it is back.' : (r.data?.error || 'Not saved.')); return; }
        edited.current.clear();
        notesSaved.current = r.data.visit.notes || '';
        keep(r.data.visit);
        setForm(formOf(r.data.visit));
        navigator.vibrate?.(30);
        toast.success(`Saved at ${timeIST(new Date().toISOString())}. Your notes for ${visit.place?.name} are updated.`, { duration: 4500 });
        refresh();
    }
    function undoChanges() {
        edited.current.clear();
        setForm(formOf(visit));
        setAdding(false);
        setDraft(EMPTY_CONTACT);
    }
    async function addContact(c) {
        if (!c.name.trim() && !c.phone.trim()) { toast.error('Add at least a name or a phone number.'); return; }
        edited.current.add('contacts');
        const contacts = [...form.contacts, c].slice(0, MAX_CONTACTS_PER_VISIT);
        setForm(f => ({ ...f, contacts }));
        if (await save({ contacts })) { setDraft(EMPTY_CONTACT); setAdding(false); }
    }
    async function removeContact(i) {
        edited.current.add('contacts');
        const contacts = form.contacts.filter((_, j) => j !== i);
        setForm(f => ({ ...f, contacts }));
        await save({ contacts });
    }
    async function pickOutcome(outcome) {
        edited.current.add('outcome');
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
    // Back goes to where he came from (History, the day, the map); with nothing behind it, to today.
    const goBack = () => { if (window.history.length > 1) router.back(); else router.push('/cloud/field'); };
    const editable = live || visit.status === 'completed';
    const planned = visit.status === 'planned';
    const ci = visit.checkIn;
    const leg = ci?.travel;
    const mustTypeLeft = live && !data.isToday;
    const known = (place.knownContacts || []).filter(k => !form.contacts.some(c => (c.phone && c.phone === k.phone) || c.name === k.name));

    const earlier = data.earlier || [];
    const shownEarlier = allEarlier ? earlier : earlier.slice(0, 2);
    const earlierCard = earlier.length > 0 && (
        <section className="vbf-card vbf-earlier" aria-label="Earlier visits here">
            <h2 className="vbf-card__title">🕘 Your earlier visits here</h2>
            {shownEarlier.map(e => (
                <Link key={e._id} href={`/cloud/field/visit/${e._id}`} className="vbf-earlier__item">
                    <span className="vbf-earlier__top">
                        <strong>{dayLabel(e.date, { long: true })}</strong>
                        {e.outcome && <span className="vbf-pill vbf-pill--info">{OUTCOME_ICONS[e.outcome]} {outcomeLabel(e.outcome)}</span>}
                    </span>
                    {e.notes ? <span className="vbf-earlier__notes">{e.notes}</span> : <span className="vbf-hist__none">No notes written</span>}
                    {(e.people.length > 0 || e.nextFollowUp) && (
                        <span className="vbf-earlier__foot">
                            {e.people.length > 0 && <span>👤 {e.people.map(p => p.name || p.phone).filter(Boolean).slice(0, 3).join(', ')}</span>}
                            {e.nextFollowUp && <span>📅 Follow up {dayLabel(e.nextFollowUp)}</span>}
                        </span>
                    )}
                </Link>
            ))}
            {earlier.length > 2 && (
                <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--sm" onClick={() => setAllEarlier(v => !v)}>{allEarlier ? 'Show fewer' : `Show all ${earlier.length}`}</button>
            )}
        </section>
    );

    return (
        <>
            <div className="vbf-top">
                <button type="button" className="vbf-icon-btn" aria-label="Back" onClick={goBack}><ArrowLeft size={20} aria-hidden="true" /></button>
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
                    {ci?.offsite && (ci.offsiteReason
                        ? <span className="vbf-fact vbf-fact--warn">⚠ {metres(ci.distanceM)} away: {ci.offsiteReason}</span>
                        : <button type="button" className="vbf-fact vbf-fact--warn vbf-fact--btn" onClick={() => { setReason(''); setSheet({ kind: 'offsite', distanceM: ci.distanceM, accuracy: ci.fix?.accuracy }); }}>⚠ {metres(ci.distanceM)} away · Add a reason</button>)}
                    {ci?.noFix && <span className="vbf-fact vbf-fact--warn">⚠ No location: {ci.noFixReason}</span>}
                    {loc?.state === 'locating' && <span className="vbf-fact vbf-fact--quiet" role="status">📡 Finding your location… carry on</span>}
                    {loc?.state === 'queued' && <span className="vbf-fact vbf-fact--quiet" role="status">📶 Location saved on the phone, sent when the signal is back</span>}
                    {(loc?.state === 'nofix' || loc?.state === 'error') && ci?.fixPending && (
                        <button type="button" className="vbf-fact vbf-fact--warn vbf-fact--btn" onClick={() => { setReason(''); setSheet({ kind: 'nofix', message: loc.message }); }}>⚠ Location not found · Fix it</button>
                    )}
                    {!loc && ci?.fixPending && live && visit.checkIn?.at && !isQueued(`/api/cloud/field/visits/${id}/check-in/location`) && (
                        <button type="button" className="vbf-fact vbf-fact--warn vbf-fact--btn" onClick={() => locate()}>⚠ Location not sent · Send it</button>
                    )}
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
            {(planned || visit.status === 'skipped') && earlierCard}

            {planned && data.isToday && (
                <div className="vbf-cta">
                    <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" onClick={() => checkIn()} disabled={busy === 'in'}>
                        📍 Check in
                    </button>
                    <button type="button" className="vbf-btn vbf-btn--quiet" onClick={() => { setReason(''); setSheet({ kind: 'skip' }); }}>Skip this visit</button>
                </div>
            )}
            {planned && !data.isToday && <div className="vbf-flag">This visit is planned for {dayLabel(visit.date, { long: true })}.</div>}

            {(live || visit.status === 'completed') && (
                <>
                    {live && earlierCard}
                    {finished && (
                        <p className="vbf-editnote" role="note">
                            ✏️ You can still change this visit. Edit the notes, people or outcome, then tap <strong>Save changes</strong>.
                            {visit.editedAt && <span> Last updated {dayLabel(String(visit.editedAt).slice(0, 10))}, {timeIST(visit.editedAt)}.</span>}
                        </p>
                    )}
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
                            onChange={e => { edited.current.add('notes'); setForm(f => ({ ...f, notes: e.target.value })); }}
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
                                    onChange={e => { const v = e.target.value; edited.current.add('nextFollowUp'); setForm(f => ({ ...f, nextFollowUp: v })); save({ nextFollowUp: v || null }); }} />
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
                                {d.link && (
                                    <div className="vbf-row">
                                        <ShareButtons doc={d} businessName={me?.business?.name} size="sm" />
                                        <a className="vbf-btn vbf-btn--sm vbf-btn--ghost" href={d.link} target="_blank" rel="noopener noreferrer">Open</a>
                                    </div>
                                )}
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

            {finished && earlierCard}
            {finished && dirty && (
                <div className="vbf-cta vbf-savebar" role="region" aria-label="Unsaved changes">
                    <p className="vbf-savebar__text"><span className="vbf-savebar__dot" aria-hidden="true" /> You have changes that are not saved yet.</p>
                    <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" disabled={saving || !form.outcome} onClick={saveChanges}>{saving ? 'Saving…' : '💾 Save changes'}</button>
                    <button type="button" className="vbf-btn vbf-btn--quiet" disabled={saving} onClick={undoChanges}>Undo my changes</button>
                </div>
            )}

            {live && (
                <div className="vbf-cta">
                    {mustTypeLeft ? (
                        <button type="button" className="vbf-btn vbf-btn--success vbf-btn--lg vbf-btn--block" disabled={!form.outcome} onClick={() => { setLeftAt(''); setSheet({ kind: 'left' }); }}>
                            ✅ Check out (enter when you left)
                        </button>
                    ) : (
                        <button type="button" className="vbf-btn vbf-btn--success vbf-btn--lg vbf-btn--block" disabled={!form.outcome || busy === 'out'} onClick={() => checkOut()}>
                            ✅ Check out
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
                    <p className="vbf-sheet__text">
                        You are checked in. Your phone put you about {metres(sheet.distanceM)} from {visit.place?.name}
                        {sheet.accuracy ? `, and its GPS is ${describeAccuracy(sheet.accuracy)}` : ''}.
                    </p>
                    <p className="vbf-sheet__text">Say why, and the office will see it with the visit.</p>
                    <div className="vbf-row">
                        {['GPS is weak inside the building', 'Met them at their other branch', 'The map pin is wrong'].map(r => (
                            <button key={r} type="button" className={`vbf-chip${reason === r ? ' is-active' : ''}`} onClick={() => setReason(r)}>{r}</button>
                        ))}
                    </div>
                    <input className="vbf-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Or type a reason" aria-label="Reason" />
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" disabled={!reason.trim() || busy === 'note'} onClick={() => sendLocationNote({ offsiteReason: reason })}>Save reason</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setSheet(null)}>Later</button>
                    </div>
                </Sheet>
            )}
            {sheet?.kind === 'nofix' && (
                <Sheet title="Location not found" icon="📡" onClose={() => setSheet(null)}>
                    <p className="vbf-sheet__text">You are checked in. {sheet.message}</p>
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" onClick={() => { setSheet(null); locate(); }}>Try the GPS again</button>
                    </div>
                    <input className="vbf-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Or say why there is no location" aria-label="Reason" />
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" disabled={!reason.trim() || busy === 'note'} onClick={() => sendLocationNote({ noFixReason: reason })}>Save without location</button>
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
