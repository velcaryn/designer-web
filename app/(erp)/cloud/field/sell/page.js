'use client';
/**
 * Sell: the quotes and invoices this rep has made. A quote goes to the
 * customer at once; an invoice waits for the office to approve and issue it,
 * or comes back with a note.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'react-hot-toast';
import { Share2 } from 'lucide-react';
import { useField } from '@/components/field/FieldShell';
import { api } from '@/components/field/api';
import { preparePdf } from '@/components/field/share';
import ShareButtons from '@/components/field/ShareButtons';
import Sheet from '@/components/field/Sheet';
import { dayLabel, docAmount, OPEN_QUOTE_LABEL } from '@/components/field/fmt';

const FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'Quote', label: 'Quotes' },
    { key: 'Invoice', label: 'Invoices' },
    { key: 'waiting', label: 'Waiting' },
];

function statusOf(d) {
    if (d.docType === 'Quote') return { cls: 'vbf-pill--done', text: 'Sent' };
    if (d.status === 'draft' && d.approval === 'pending') return { cls: 'vbf-pill--warn', text: 'Waiting for approval' };
    if (d.status === 'draft' && d.approval === 'sent_back') return { cls: 'vbf-pill--bad', text: 'Sent back' };
    if (d.status === 'cancelled') return { cls: 'vbf-pill--bad', text: 'Cancelled' };
    return { cls: 'vbf-pill--done', text: 'Issued' };
}

const istDay = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');

export default function FieldSell() {
    const { me, refreshKey } = useField();
    const [docs, setDocs] = useState(null);
    const [filter, setFilter] = useState('all');
    const [withdrawing, setWithdrawing] = useState(null);
    const [sharing, setSharing] = useState(null);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        const r = await api('/api/cloud/field/documents');
        setDocs(r.ok ? r.data.documents || [] : []);
    }, []);
    useEffect(() => { load(); }, [load, refreshKey]);

    async function withdraw(d) {
        setBusy(true);
        const r = await api(`/api/cloud/field/documents/${d._id}`, { method: 'DELETE' });
        setBusy(false);
        if (!r.ok) { toast.error(r.data?.error || 'Could not withdraw it.'); return; }
        setWithdrawing(null);
        toast.success('Withdrawn.');
        load();
    }

    const list = (docs || []).filter(d => filter === 'all' ? true
        : filter === 'waiting' ? (d.status === 'draft' && ['pending', 'sent_back'].includes(d.approval))
        : d.docType === filter);

    return (
        <>
            <div className="vbf-top">
                <h1 className="vbf-top__title">Quotes &amp; invoices</h1>
            </div>
            <Link className="vbf-btn vbf-btn--block vbf-pricelink" href="/cloud/field/sell/prices">🏷️ Price list: search any product and its rate</Link>
            <div className="vbf-grid2">
                <Link className="vbf-btn vbf-btn--primary" href="/cloud/field/sell/new?type=Quote">📝 New quote</Link>
                <Link className="vbf-btn" href="/cloud/field/sell/new?type=Invoice">🧾 New invoice</Link>
            </div>
            <div className="vbf-row" role="tablist" aria-label="Show">
                {FILTERS.map(f => (
                    <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={`vbf-chip${filter === f.key ? ' is-active' : ''}`} onClick={() => setFilter(f.key)}>{f.label}</button>
                ))}
            </div>
            {docs === null ? <div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div> : list.length === 0 ? (
                <div className="vbf-card vbf-empty">
                    <span className="vbf-empty__icon" aria-hidden="true">🧾</span>
                    <p>{docs.length ? 'Nothing here.' : 'No quotes or invoices yet. Make one from a visit, or with the buttons above.'}</p>
                </div>
            ) : (
                <ul className="vbf-docs">
                    {list.map(d => {
                        const st = statusOf(d);
                        return (
                            <li key={d._id} className="vbf-doc">
                                <div className="vbf-doc__top">
                                    <div>
                                        <div className="vbf-doc__num">{d.docNumber || `${d.docType} (not issued yet)`}</div>
                                        <div className="vbf-doc__meta">{d.customer || OPEN_QUOTE_LABEL} · {dayLabel(istDay(d.createdAt))} · {d.lines} item{d.lines === 1 ? '' : 's'}</div>
                                    </div>
                                    <span className="vbf-doc__amt">{docAmount(d)}</span>
                                </div>
                                <div><span className={`vbf-pill ${st.cls}`}>{st.text}</span></div>
                                {d.approval === 'sent_back' && d.status === 'draft' && d.sentBackNote && <p className="vbf-doc__note">Office: {d.sentBackNote}</p>}
                                <div className="vbf-doc__actions">
                                    {d.link && <a className="vbf-btn vbf-btn--sm" href={d.link} target="_blank" rel="noopener noreferrer">Open</a>}
                                    {d.link && <button type="button" className="vbf-btn vbf-btn--sm vbf-btn--primary" onClick={() => { preparePdf(d); setSharing(d); }}><Share2 size={16} aria-hidden="true" /> Share</button>}
                                    {d.status === 'draft' && ['pending', 'sent_back'].includes(d.approval) && (
                                        <button type="button" className="vbf-btn vbf-btn--sm vbf-btn--danger" onClick={() => setWithdrawing(d)}>Withdraw</button>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
            {sharing && (
                <Sheet title={`Share ${sharing.docNumber}`} icon="📤" onClose={() => setSharing(null)}>
                    <p className="vbf-sheet__text">{sharing.customer || OPEN_QUOTE_LABEL} · {docAmount(sharing)}. The PDF opens in WhatsApp like any document; the link opens the same {sharing.docType === 'Quote' ? 'quote' : 'invoice'} online.</p>
                    <ShareButtons doc={sharing} businessName={me?.business?.name} />
                </Sheet>
            )}
            {withdrawing && (
                <Sheet title="Withdraw this invoice?" icon="↩️" onClose={() => setWithdrawing(null)}>
                    <p className="vbf-sheet__text">{withdrawing.customer || 'It'} · {docAmount(withdrawing)}. It is deleted and the office no longer sees it.</p>
                    <div className="vbf-sheet__actions">
                        <button type="button" className="vbf-btn vbf-btn--danger vbf-btn--block" disabled={busy} onClick={() => withdraw(withdrawing)}>{busy ? 'Withdrawing…' : 'Withdraw it'}</button>
                        <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setWithdrawing(null)}>Keep it</button>
                    </div>
                </Sheet>
            )}
        </>
    );
}
