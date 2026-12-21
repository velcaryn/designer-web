'use client';
/**
 * Sales: every quote and invoice, newest first, with what is still owed.
 * Tap one for its PDF; changes are made in the dashboard's editor, which the
 * card links to. The totals are this month's, in India time.
 */
import { useEffect, useMemo, useState } from 'react';
import { FileText, ExternalLink, Search } from 'lucide-react';
import { get } from '@/components/mobile/api';
import { formatRupees, dayLabel } from '@/components/field/fmt';
import { istDayKey } from '@/lib/cloud/field/geo';

const FILTERS = [
    { key: 'all', label: 'All' },
    { key: 'Invoice', label: 'Invoices' },
    { key: 'Quotation', label: 'Quotes' },
    { key: 'due', label: 'Owed' },
    { key: 'approval', label: 'To approve' },
];

const STATUS = {
    paid: ['Paid', 'vbf-pill--done'],
    partially_paid: ['Part paid', 'vbf-pill--info'],
    overdue: ['Overdue', 'vbf-pill--bad'],
    sent: ['Sent', 'vbf-pill--done'],
    issued: ['Issued', 'vbf-pill--done'],
    draft: ['Draft', 'vbf-pill--warn'],
    cancelled: ['Cancelled', 'vbf-pill--bad'],
    accepted: ['Accepted', 'vbf-pill--done'],
};

const dayOf = (d) => istDayKey(new Date(d.issuedAt || d.createdAt));
const isQuote = (d) => /quot/i.test(d.docType || '');

function statusOf(d) {
    if (d.approval?.status === 'pending') return ['Waiting for approval', 'vbf-pill--warn'];
    if (d.approval?.status === 'sent_back') return ['Sent back', 'vbf-pill--warn'];
    const s = d.docType === 'Invoice' ? (d.computedStatus || d.status) : d.status;
    return STATUS[s] || [String(s || '').replace(/_/g, ' '), ''];
}

export default function SalesPage() {
    const [state, setState] = useState({ status: 'loading', docs: [], error: '' });
    const [filter, setFilter] = useState('all');
    const [q, setQ] = useState('');

    useEffect(() => {
        let alive = true;
        get('/api/cloud/documents').then(r => {
            if (!alive) return;
            if (!r.ok) setState({ status: 'error', docs: [], error: r.data?.error || 'Could not load the documents.' });
            else setState({ status: 'ready', docs: (r.data.documents || []).filter(d => d.docType === 'Invoice' || isQuote(d)), error: '' });
        });
        return () => { alive = false; };
    }, []);

    const month = istDayKey().slice(0, 7);
    const totals = useMemo(() => {
        const inv = state.docs.filter(d => d.docType === 'Invoice' && d.status !== 'cancelled' && d.status !== 'draft');
        const mine = inv.filter(d => dayOf(d).startsWith(month));
        return {
            billed: mine.reduce((s, d) => s + (Number(d.grandTotal) || 0), 0),
            count: mine.length,
            owed: inv.reduce((s, d) => s + Math.max(0, Number(d.balanceDue) || 0), 0),
            quotes: state.docs.filter(d => isQuote(d) && dayOf(d).startsWith(month)).length,
            approvals: state.docs.filter(d => d.approval?.status === 'pending').length,
        };
    }, [state.docs, month]);

    const shown = useMemo(() => {
        const text = q.trim().toLowerCase();
        return state.docs.filter(d => {
            if (filter === 'Invoice' && d.docType !== 'Invoice') return false;
            if (filter === 'Quotation' && !isQuote(d)) return false;
            if (filter === 'due' && !(d.docType === 'Invoice' && Number(d.balanceDue) > 0.5)) return false;
            if (filter === 'approval' && d.approval?.status !== 'pending') return false;
            if (!text) return true;
            return `${d.docNumber || ''} ${d.customer?.name || ''} ${d.customer?.company || ''}`.toLowerCase().includes(text);
        });
    }, [state.docs, filter, q]);

    return (
        <>
            <header className="vbm-top">
                <div>
                    <p className="vbm-top__brand">VelBiz · Sales</p>
                    <h1 className="vbm-top__title">Quotes &amp; invoices</h1>
                </div>
            </header>
            <div className="vbm-tiles">
                <div className="vbm-tile"><span>Billed this month</span><strong>{formatRupees(totals.billed)}</strong><em>{totals.count} invoice{totals.count === 1 ? '' : 's'}</em></div>
                <div className="vbm-tile"><span>Still owed</span><strong>{formatRupees(totals.owed)}</strong><em>all invoices</em></div>
                <div className="vbm-tile"><span>Quotes this month</span><strong>{totals.quotes}</strong><em>{totals.approvals ? `${totals.approvals} invoice${totals.approvals === 1 ? '' : 's'} to approve` : 'none to approve'}</em></div>
            </div>
            <label className="vbf-search vbm-search">
                <Search size={18} aria-hidden="true" />
                <input className="vbf-input" type="search" placeholder="Number or customer" value={q} onChange={e => setQ(e.target.value)} aria-label="Search quotes and invoices" />
            </label>
            <div className="vbm-filters" role="tablist" aria-label="Show">
                {FILTERS.map(f => (
                    <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={`vbf-chip${filter === f.key ? ' is-active' : ''}`} onClick={() => setFilter(f.key)}>{f.label}</button>
                ))}
            </div>
            {state.status === 'loading' && <div className="vbm-skeleton" aria-busy="true"><div /><div /><div /></div>}
            {state.status === 'error' && <p className="vbm-error" role="alert">{state.error}</p>}
            {state.status === 'ready' && shown.length === 0 && <div className="vbf-empty"><p>Nothing here.</p></div>}
            <ul className="vbm-doclist">
                {shown.map(d => {
                    const [label, cls] = statusOf(d);
                    return (
                        <li key={d._id} className="vbf-card vbm-doc">
                            <div className="vbm-doc__top">
                                <div>
                                    <p className="vbm-doc__num">{isQuote(d) ? 'Quote' : 'Invoice'} {d.docNumber || '(draft)'}</p>
                                    <p className="vbm-doc__who">{d.customer?.name || d.customer?.company || 'No customer yet'}</p>
                                    <p className="vbf-muted">{dayLabel(dayOf(d))}{d.createdBy?.via === 'field' && d.createdBy?.name ? ` · by ${d.createdBy.name}` : ''}</p>
                                </div>
                                <div className="vbm-doc__amt">
                                    <strong>{formatRupees(d.grandTotal)}</strong>
                                    <span className={`vbf-pill ${cls}`}>{label}</span>
                                </div>
                            </div>
                            {d.docType === 'Invoice' && Number(d.balanceDue) > 0.5 && d.status !== 'cancelled' && <p className="vbm-doc__due">Owed {formatRupees(d.balanceDue)}</p>}
                            <div className="vbf-row">
                                <a className="vbf-btn vbf-btn--sm" href={`/api/cloud/documents/${d._id}/pdf`} target="_blank" rel="noopener noreferrer"><FileText size={15} aria-hidden="true" /> PDF</a>
                                <a className="vbf-btn vbf-btn--sm vbf-btn--ghost" href={`/cloud/dashboard/documents/new?edit=${d._id}`} target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" /> Open in dashboard</a>
                            </div>
                        </li>
                    );
                })}
            </ul>
        </>
    );
}
