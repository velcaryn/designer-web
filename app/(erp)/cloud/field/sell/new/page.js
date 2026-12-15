'use client';
/**
 * Make a quote or an invoice on the phone: the customer (already filled in
 * when it comes from a visit), items from the live catalog with the stock in
 * hand, quantities by the piece or the box, and the totals worked out by the
 * same arithmetic as the invoice itself. Prices are the list prices; the
 * office can adjust them when it approves an invoice. An item with no price
 * can go on an invoice (the office prices it) but not on a quote, which
 * reaches the customer at once.
 */
import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { ArrowLeft, Minus, Plus, Search, X } from 'lucide-react';
import { api } from '@/components/field/api';
import { computeInvoice } from '@/lib/cloud/invoice/calc';
import { perLineUnit, toBaseQty } from '@/lib/cloud/inventory/units';
import { formatRupees, placeTypeOf, missingQuotePrices, unpricedQuoteMessage } from '@/components/field/fmt';

const money = (n) => formatRupees(n);

function Builder() {
    const params = useSearchParams();
    const router = useRouter();
    const visitId = params.get('visit') || '';
    const [docType, setDocType] = useState(params.get('type') === 'Invoice' ? 'Invoice' : 'Quote');
    const [places, setPlaces] = useState(null);
    const [catalog, setCatalog] = useState(null);
    const [customerId, setCustomerId] = useState(params.get('client') || '');
    const [pickCustomer, setPickCustomer] = useState(false);
    const [cq, setCq] = useState('');
    const [q, setQ] = useState('');
    const [cart, setCart] = useState([]); // [{ itemId, qty, unit }]
    const [notes, setNotes] = useState('');
    const [busy, setBusy] = useState(false);
    const [made, setMade] = useState(null);

    useEffect(() => {
        api('/api/cloud/field/places').then(r => setPlaces(r.ok ? r.data.places || [] : []));
        api('/api/cloud/field/catalog').then(r => setCatalog(r.ok ? r.data : { items: [] }));
    }, []);

    const byId = useMemo(() => new Map((catalog?.items || []).map(i => [i.itemId, i])), [catalog]);
    const customer = (places || []).find(p => p._id === customerId) || null;

    const lines = cart.map(c => {
        const item = byId.get(c.itemId);
        return item ? { ...c, item, rate: perLineUnit(item, item.price, c.unit), base: toBaseQty(item, c.qty, c.unit) } : null;
    }).filter(Boolean);
    const calc = computeInvoice({ lines: lines.map(l => ({ qty: l.qty, rate: l.rate, taxRate: l.item.taxRate })), roundOff: true });
    const unpricedForQuote = missingQuotePrices(docType, lines.map(l => ({ name: l.item.name, price: l.item.price })));
    const someUnpriced = lines.some(l => !(l.item.price > 0));

    const results = useMemo(() => {
        const items = catalog?.items || [];
        const t = q.trim().toLowerCase();
        if (!t) return items.slice(0, 30);
        return items.filter(i => `${i.name} ${i.manufacturer} ${i.pack}`.toLowerCase().includes(t)).slice(0, 40);
    }, [catalog, q]);

    function add(item) {
        setCart(c => c.some(x => x.itemId === item.itemId) ? c : [...c, { itemId: item.itemId, qty: 1, unit: item.units[item.units.length - 1] }]);
        setQ('');
        toast.success(`${item.name} added`, { duration: 1500 });
    }
    const setLine = (itemId, patch) => setCart(c => c.map(x => (x.itemId === itemId ? { ...x, ...patch } : x)));
    const removeLine = (itemId) => setCart(c => c.filter(x => x.itemId !== itemId));

    async function submit() {
        if (!customer) { toast.error('Choose the customer.'); return; }
        if (!lines.length) { toast.error('Add at least one item.'); return; }
        if (lines.some(l => !(l.qty > 0))) { toast.error('Every item needs a quantity.'); return; }
        setBusy(true);
        const r = await api('/api/cloud/field/documents', {
            method: 'POST',
            body: { docType, clientId: customer._id, visitId: visitId || undefined, lines: lines.map(l => ({ itemId: l.itemId, qty: l.qty, unit: l.unit })), notes },
        });
        setBusy(false);
        if (!r.ok) { toast.error(r.data?.error || 'Could not save it.'); return; }
        navigator.vibrate?.(40);
        setMade(r.data.document);
    }

    if (made) {
        const isQuote = made.docType === 'Quote';
        return (
            <div className="vbf-card vbf-empty" style={{ marginTop: 24 }}>
                <span className="vbf-empty__icon" aria-hidden="true">{isQuote ? '📨' : '⏳'}</span>
                <h1 className="vbf-top__title" style={{ flex: 'none' }}>{isQuote ? `Quote ${made.docNumber} is ready` : 'Sent to the office'}</h1>
                <p>{isQuote ? `${made.customer} · ${money(made.grandTotal)}. Share it with them now.` : `${made.customer} · ${money(made.grandTotal)}. The office checks and issues it; you will get a notice when it is approved.`}</p>
                {made.link && <a className="vbf-btn vbf-btn--primary vbf-btn--block" href={made.link} target="_blank" rel="noopener noreferrer">Open the quote</a>}
                {visitId ? <Link className="vbf-btn vbf-btn--block" href={`/cloud/field/visit/${visitId}`}>Back to the visit</Link> : <Link className="vbf-btn vbf-btn--block" href="/cloud/field/sell">See all quotes and invoices</Link>}
            </div>
        );
    }

    const matches = (places || []).filter(p => !cq.trim() || p.name.toLowerCase().includes(cq.trim().toLowerCase())).slice(0, 40);

    return (
        <>
            <div className="vbf-top">
                <button type="button" className="vbf-icon-btn" onClick={() => (visitId ? router.push(`/cloud/field/visit/${visitId}`) : router.push('/cloud/field/sell'))} aria-label="Back"><ArrowLeft size={20} aria-hidden="true" /></button>
                <h1 className="vbf-top__title">New {docType === 'Quote' ? 'quote' : 'invoice'}</h1>
            </div>

            <div className="vbf-seg" role="radiogroup" aria-label="Document" style={{ alignSelf: 'flex-start' }}>
                {['Quote', 'Invoice'].map(t => (
                    <button key={t} type="button" role="radio" aria-checked={docType === t} className={docType === t ? 'is-active' : ''} onClick={() => setDocType(t)}>{t}</button>
                ))}
            </div>
            {docType === 'Invoice' && <p className="vbf-muted">An invoice goes to the office for approval before it is issued.</p>}

            <section className="vbf-card">
                <h2 className="vbf-card__title">Customer</h2>
                {customer && !pickCustomer ? (
                    <div className="vbf-contact">
                        <span className="vbf-list__icon" aria-hidden="true">{placeTypeOf(customer.placeType).icon}</span>
                        <div className="vbf-contact__main">
                            <span className="vbf-contact__name">{customer.name}</span>
                            <span className="vbf-contact__meta">{[customer.area, customer.gstin && `GSTIN ${customer.gstin}`].filter(Boolean).join(' · ')}</span>
                        </div>
                        {!visitId && <button type="button" className="vbf-btn vbf-btn--sm" onClick={() => setPickCustomer(true)}>Change</button>}
                    </div>
                ) : (
                    <>
                        <input className="vbf-input" type="search" placeholder="Search customers" value={cq} onChange={e => setCq(e.target.value)} aria-label="Search customers" />
                        <ul className="vbf-list">
                            {places === null && <li className="vbf-muted">Loading…</li>}
                            {matches.map(p => (
                                <li key={p._id}>
                                    <button type="button" className="vbf-list__item" onClick={() => { setCustomerId(p._id); setPickCustomer(false); setCq(''); }}>
                                        <span className="vbf-list__icon" aria-hidden="true">{placeTypeOf(p.placeType).icon}</span>
                                        <span className="vbf-list__main"><span className="vbf-list__title">{p.name}</span><span className="vbf-list__sub">{p.area || p.address}</span></span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </section>

            {lines.length > 0 && (
                <section className="vbf-card">
                    <h2 className="vbf-card__title">Items ({lines.length})</h2>
                    {lines.map(l => {
                        const over = l.base > (l.item.stock || 0);
                        return (
                            <div key={l.itemId} className="vbf-line">
                                <div className="vbf-line__top">
                                    <div className="vbf-item__main">
                                        <span className="vbf-item__name">{l.item.name}</span>
                                        <span className="vbf-item__meta">{l.rate > 0 ? `${money(l.rate)} per ${l.unit}` : 'No price yet'} · GST {l.item.taxRate}%{l.item.mrp ? ` · MRP ${money(perLineUnit(l.item, l.item.mrp, l.unit))}` : ''}</span>
                                        <span className={`vbf-item__stock${over ? ' is-low' : ''}`}>{over ? `Only ${l.item.stockText} in stock` : `In stock: ${l.item.stockText}`}</span>
                                    </div>
                                    <button type="button" className="vbf-icon-btn" onClick={() => removeLine(l.itemId)} aria-label={`Remove ${l.item.name}`}><X size={18} aria-hidden="true" /></button>
                                </div>
                                <div className="vbf-line__controls">
                                    <div className="vbf-stepper">
                                        <button type="button" onClick={() => setLine(l.itemId, { qty: Math.max(1, (Number(l.qty) || 0) - 1) })} aria-label="One less"><Minus size={18} aria-hidden="true" /></button>
                                        <input type="number" inputMode="numeric" min="1" value={l.qty} onChange={e => setLine(l.itemId, { qty: e.target.value === '' ? '' : Math.max(0, Number(e.target.value)) })} aria-label={`Quantity of ${l.item.name}`} />
                                        <button type="button" onClick={() => setLine(l.itemId, { qty: (Number(l.qty) || 0) + 1 })} aria-label="One more"><Plus size={18} aria-hidden="true" /></button>
                                    </div>
                                    {l.item.units.length > 1 && (
                                        <div className="vbf-seg" role="radiogroup" aria-label="Unit">
                                            {l.item.units.map(u => <button key={u} type="button" role="radio" aria-checked={l.unit === u} className={l.unit === u ? 'is-active' : ''} onClick={() => setLine(l.itemId, { unit: u })}>{u}</button>)}
                                        </div>
                                    )}
                                    {l.rate > 0 ? <strong>{money((Number(l.qty) || 0) * l.rate)}</strong> : <span className="vbf-muted">Priced by the office</span>}
                                </div>
                            </div>
                        );
                    })}
                    <div className="vbf-totals">
                        <div className="vbf-total-row"><span>Taxable value</span><span>{money(calc.totals.taxableTotal)}</span></div>
                        <div className="vbf-total-row"><span>GST</span><span>{money(calc.totals.taxTotal)}</span></div>
                        {calc.totals.roundOff !== 0 && <div className="vbf-total-row"><span>Round off</span><span>{money(calc.totals.roundOff)}</span></div>}
                        <div className="vbf-grand"><span>Total</span><span>{money(calc.totals.grandTotal)}</span></div>
                    </div>
                    {someUnpriced && <p className="vbf-muted">Items without a price are not in this total yet.</p>}
                </section>
            )}

            <section className="vbf-card">
                <h2 className="vbf-card__title"><Search size={18} aria-hidden="true" /> Add items</h2>
                <input className="vbf-input" type="search" placeholder="Search products" value={q} onChange={e => setQ(e.target.value)} aria-label="Search products" />
                {catalog === null ? <p className="vbf-muted">Loading the catalog…</p> : (
                    <ul className="vbf-items">
                        {results.map(i => {
                            const inCart = cart.some(c => c.itemId === i.itemId);
                            return (
                                <li key={i.itemId} className={`vbf-item${inCart ? ' is-active' : ''}`}>
                                    <div className="vbf-item__main">
                                        <span className="vbf-item__name">{i.name}</span>
                                        <span className="vbf-item__meta">{[i.manufacturer, i.pack].filter(Boolean).join(' · ')}{i.manufacturer || i.pack ? ' · ' : ''}{i.price > 0 ? `${money(perLineUnit(i, i.price, i.units[i.units.length - 1]))} per ${i.units[i.units.length - 1]}` : 'No price yet'}</span>
                                        <span className={`vbf-item__stock${i.stock > 0 ? '' : ' is-low'}`}>{i.stock > 0 ? i.stockText : 'Out of stock'}</span>
                                    </div>
                                    <button type="button" className="vbf-btn vbf-btn--sm" onClick={() => add(i)} disabled={inCart}>{inCart ? 'Added' : 'Add'}</button>
                                </li>
                            );
                        })}
                        {results.length === 0 && <li className="vbf-muted">No product by that name.</li>}
                    </ul>
                )}
            </section>

            <label className="vbf-field">
                <span className="vbf-label">Note on the {docType === 'Quote' ? 'quote' : 'invoice'} (optional)</span>
                <textarea className="vbf-textarea" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
            </label>

            <div className="vbf-cta">
                {unpricedForQuote.length > 0 && <p className="vbf-cta__hint" role="status">{unpricedQuoteMessage(unpricedForQuote)}</p>}
                {docType === 'Invoice' && someUnpriced && <p className="vbf-cta__hint">The office sets the price of items without one when it issues the invoice.</p>}
                <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" onClick={submit} disabled={busy || !customer || !lines.length || unpricedForQuote.length > 0}>
                    {busy ? 'Saving…' : docType === 'Quote' ? `Send quote · ${money(calc.totals.grandTotal)}` : someUnpriced ? 'Send for approval' : `Send for approval · ${money(calc.totals.grandTotal)}`}
                </button>
            </div>
        </>
    );
}

export default function FieldSellNew() {
    return (
        <Suspense fallback={<div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>}>
            <Builder />
        </Suspense>
    );
}
