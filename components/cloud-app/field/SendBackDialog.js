'use client';
/**
 * Send a field invoice back to the rep who made it, with a note they read on
 * their phone. It stays a draft: nothing is numbered, issued or posted.
 */
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { formatRupees } from '@/lib/cloud/field/constants';
import './fieldOffice.css';

const MAX_NOTE = 300; // the route keeps this much (sanitizeReason)

export default function SendBackDialog({ doc, onClose, onDone }) {
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const box = useRef(null);
    const closeRef = useRef(onClose);
    const who = doc.createdBy?.name || 'the rep';
    const lines = (doc.lineItems || []).length;
    const worth = doc.grandTotal > 0 ? formatRupees(doc.grandTotal) : `${lines} item${lines === 1 ? '' : 's'}, not priced yet`;

    // The page passes a new onClose on every render: keep the latest in a ref,
    // so the box is focused once and Escape always closes.
    useEffect(() => { closeRef.current = onClose; }, [onClose]);
    useEffect(() => {
        box.current?.focus();
        const onKey = (e) => { if (e.key === 'Escape') closeRef.current(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);

    async function submit(e) {
        e.preventDefault();
        if (!note.trim()) { toast.error(`Write a note for ${who}.`); return; }
        setBusy(true);
        try {
            const res = await fetch(`/api/cloud/documents/${doc._id}/send-back`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note }) });
            const d = await res.json().catch(() => ({}));
            if (!res.ok) { toast.error(d.error || 'Could not send it back.'); return; }
            toast.success(`Sent back. ${who} has been told.`);
            onDone();
        } catch {
            toast.error('Network error. Try again.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="vfo-overlay vfo-overlay--center" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
            <form className="vfo-dialog" role="dialog" aria-modal="true" aria-labelledby="vfo-sendback-title" onSubmit={submit}>
                <h2 id="vfo-sendback-title" className="vfo-card__title">Send back to {who}</h2>
                <p className="vfo-muted">
                    {doc.customer?.name || 'This invoice'} · {worth}. It stays a draft, and {who} sees your note on their phone.
                </p>
                <label className="vfo-field">
                    What should change?
                    <textarea ref={box} className="vfo-input vfo-textarea" rows={4} maxLength={MAX_NOTE} value={note} onChange={e => setNote(e.target.value)} aria-describedby="vfo-sendback-left" />
                </label>
                <p id="vfo-sendback-left" className="vfo-muted" style={{ marginTop: -4, textAlign: 'right' }}>{MAX_NOTE - note.length} characters left</p>
                <div className="vfo-tools" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="vfo-btn" onClick={onClose}>Cancel</button>
                    <button type="submit" className="vfo-btn vfo-btn--primary" disabled={busy || !note.trim()}>{busy ? 'Sending…' : 'Send back'}</button>
                </div>
            </form>
        </div>
    );
}
