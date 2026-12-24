'use client';
/**
 * End my day: what is left undone, and roughly how many km the rep travelled.
 * The km box opens the number pad; words go in the note below it, and either
 * box takes both (readTravelled). Something must be entered, and 0 will do,
 * so a forgotten figure is asked for while the rep still remembers it.
 *
 * On a day already ended (`ending` false) the same sheet adds or corrects it.
 */
import { useId, useRef, useState } from 'react';
import Sheet from './Sheet';
import { readTravelled, MAX_DAY_KM } from './fmt';

export default function EndDaySheet({ ending, summary: s, livePlace = '', busy, onSubmit, onClose }) {
    const [km, setKm] = useState(Number.isFinite(s.enteredKm) ? String(s.enteredKm) : '');
    const [note, setNote] = useState(s.enteredNote || '');
    const [error, setError] = useState('');
    const box = useRef(null);
    const id = useId();

    function submit(e) {
        e.preventDefault();
        if (busy) return;
        const t = readTravelled(km, note);
        const tooMuch = t && t.km === null && /\d/.test(km);
        if (!t || tooMuch) {
            setError(tooMuch ? `That is more than ${MAX_DAY_KM.toLocaleString('en-IN')} km. Check the number.` : 'Enter the km, roughly. Type 0 if you did not travel.');
            box.current?.focus();
            return;
        }
        onSubmit({ km, kmNote: note });
    }

    return (
        <Sheet title={ending ? 'End your day?' : 'Km travelled today'} icon={ending ? '🌇' : '🛣'} onClose={onClose}>
            <form className="vbf-endday" onSubmit={submit} noValidate>
                {ending && (
                    <p className="vbf-sheet__text">
                        {s.done} of {s.total} visit{s.total === 1 ? '' : 's'} done.
                        {s.pending > 0 ? ` ${s.pending} not visited will show as not done.` : ''}
                        {livePlace ? ` You are still checked in at ${livePlace}; it will be checked out now.` : ''}
                    </p>
                )}
                <div className="vbf-field">
                    <label className="vbf-label" htmlFor={`${id}-km`}>About how many km did you travel today?</label>
                    <div className="vbf-km">
                        <input
                            ref={box} id={`${id}-km`} className="vbf-input vbf-km__box" type="text" inputMode="decimal" autoComplete="off" enterKeyHint="done"
                            maxLength={60} placeholder="e.g. 25" value={km} onChange={e => { setKm(e.target.value); setError(''); }}
                            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined}
                        />
                        <span className="vbf-km__unit" aria-hidden="true">km</span>
                    </div>
                    {error && <p id={`${id}-err`} className="vbf-km__error" role="alert">{error}</p>}
                </div>
                <div className="vbf-field">
                    <label className="vbf-label" htmlFor={`${id}-note`}>Note (optional)</label>
                    <input
                        id={`${id}-note`} className="vbf-input" type="text" autoComplete="off" enterKeyHint="done" maxLength={200}
                        placeholder="e.g. bus to Palayamkottai, then bike" value={note} onChange={e => { setNote(e.target.value); setError(''); }}
                    />
                </div>
                <div className="vbf-sheet__actions">
                    <button type="submit" className="vbf-btn vbf-btn--primary vbf-btn--block" disabled={busy}>{ending ? (busy ? 'Ending…' : 'End my day') : (busy ? 'Saving…' : 'Save')}</button>
                    <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={onClose}>{ending ? 'Not yet' : 'Cancel'}</button>
                </div>
            </form>
        </Sheet>
    );
}
