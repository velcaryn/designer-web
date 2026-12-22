'use client';
/**
 * Make a quote or an invoice on the phone: the customer (already filled in
 * when it comes from a visit), or none at all for an open quote; items from
 * the live catalog with the stock in hand; quantities by the piece or the
 * box; a selling price on every line, filled in from the list price and open
 * to change; and the totals worked out by the same arithmetic as the invoice.
 *
 * A quote reaches the customer at once, so every line needs a price. An
 * invoice can leave one empty: the office prices it when it approves it.
 * A price the rep sets is shown to the office beside the list price.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { ArrowLeft, Minus, Plus, Search, X } from 'lucide-react';
import { api } from '@/components/field/api';
import { useField } from '@/components/field/FieldShell';
import ShareButtons from '@/components/field/ShareButtons';
import { computeInvoice } from '@/lib/cloud/invoice/calc';
import { perLineUnit, perBaseUnit, toBaseQty } from '@/lib/cloud/inventory/units';
import { searchCatalog, brandsOf } from '@/components/field/catalogSearch';
import ProductCard from '@/components/field/ProductCard';
import { formatRupees, placeTypeOf, missingQuotePrices, unpricedQuoteMessage, repPrice, OPEN_QUOTE_LABEL } from '@/components/field/fmt';

const money = (n) => formatRupees(n);
/** A price as its box shows it: at most two places, no trailing zeros. */
// A price as the rep would type it: whole rupees stay whole (125), paise always show two
// places (125.50, never 125.5), so a converted Box price reads like money.
const asPriceText = (n) => {
    const r = Math.round(Number(n) * 100) / 100;
    if (!(r > 0)) return '';
    return Number.isInteger(r) ? String(r) : r.toFixed(2);
};

function Builder() {
    const params = useSearchParams();
    const router = useRouter();
    const { me } = useField();
    const visitId = params.get('visit') || '';
    const [docType, setDocType] = useState(params.get('type') === 'Invoice' ? 'Invoice' : 'Quote');
    const [places, setPlaces] = useState(null);
    const [catalog, setCatalog] = useState(null);
    const [customerId, setCustomerId] = useState(params.get('client') || '');
    const [openQuote, setOpenQuote] = useState(false);
    const [pickCustomer, setPickCustomer] = useState(false);
    const [cq, setCq] = useState('');
    const [q, setQ] = useState('');
    // [{ itemId, qty, unit, price, basePrice }]: price as the box shows it, per `unit`;
    // basePrice the same per base unit, unrounded, so Box to Pcs and back is exact.
    const [cart, setCart] = useState([]);
    const [notes, setNotes] = useState('');
    const [busy, setBusy] = useState(false);
    const [made, setMade] = useState(null);

    useEffect(() => {
        api('/api/cloud/field/places').then(r => setPlaces(r.ok ? r.data.places || [] : []));
        api('/api/cloud/field/catalog').then(r => setCatalog(r.ok ? r.data : { items: [] }));
    }, []);

    const isQuote = docType === 'Quote';
    const byId = useMemo(() => new Map((catalog?.items || []).map(i => [i.itemId, i])), [catalog]);
    const customer = openQuote ? null : (places || []).find(p => p._id === customerId) || null;

    const lines = cart.map(c => {
        const item = byId.get(c.itemId);
        if (!item) return null;
        const typed = repPrice(c.price);
        const rate = typed.value || 0;
        const listRate = perLineUnit(item, item.price, c.unit);
        const mrp = perLineUnit(item, item.mrp, c.unit);
        return {
            ...c, item, rate, listRate, mrp,
            badPrice: typed.given && typed.value === null,
            belowList: listRate > 0 && rate > 0 && rate < listRate - 0.004,
            aboveMrp: mrp > 0 && rate * (1 + (Number(item.taxRate) || 0) / 100) > mrp + 0.005,
            base: toBaseQty(item, c.qty, c.unit),
        };
    }).filter(Boolean);
    const calc = computeInvoice({ lines: lines.map(l => ({ qty: l.qty, rate: l.rate, taxRate: l.item.taxRate })), roundOff: true });
    const unpricedForQuote = missingQuotePrices(docType, lines.map(l => ({ name: l.item.name, price: l.rate })));
    const badPrices = lines.filter(l => l.badPrice).map(l => l.item.name);
    const someUnpriced = lines.some(l => !(l.rate > 0));
    const hasBuyer = !!customer || (isQuote && openQuote);

    const [brand, setBrand] = useState('');
    // Searching: every word must be found; what is in stock first. With nothing typed, the stocked items.
    const found = useMemo(() => {
        const items = catalog?.items || [];
        if (!q.trim()) return items.filter(i => i.stock > 0).concat(items.filter(i => !(i.stock > 0)));
        return searchCatalog(items, q);
    }, [catalog, q]);
    const brands = useMemo(() => brandsOf(found), [found]);
    const chosen = brands.some(b => b.brand === brand) ? brand : '';
    const results = useMemo(() => (chosen ? found.filter(i => i.manufacturer === chosen) : found).slice(0, 40), [found, chosen]);

    // "Quote it" on the price list arrives with the product already chosen.
    const preAdd = useRef(params.get('add') || '');
    useEffect(() => {
        if (!preAdd.current || !catalog) return;
        const item = (catalog.items || []).find(i => i.itemId === preAdd.current);
        preAdd.current = '';
        if (item) add(item);
    }, [catalog]);

    function add(item) {
        const unit = item.units[item.units.length - 1];
        setCart(c => c.some(x => x.itemId === item.itemId) ? c : [...c, { itemId: item.itemId, qty: 1, unit, price: asPriceText(perLineUnit(item, item.price, unit)), basePrice: item.price > 0 ? item.price : null }]);
        setQ('');
        toast.success(`${item.name} added`, { duration: 1500 });
    }
    const setLine = (itemId, patch) => setCart(c => c.map(x => (x.itemId === itemId ? { ...x, ...patch } : x)));
    const removeLine = (itemId) => setCart(c => c.filter(x => x.itemId !== itemId));
    // Switching Pcs and Box carries the price across: ₹550 a box of 100 is ₹5.50 a piece.
    function setUnit(l, unit) {
        const price = l.basePrice ? asPriceText(perLineUnit(l.item, l.basePrice, unit)) : l.price;
        setLine(l.itemId, { unit, price });
    }
    function setPrice(l, text) {
        const price = text.replace(/[^\d.,]/g, '').slice(0, 12);
        const typed = repPrice(price);
        setLine(l.itemId, { price, basePrice: typed.value ? perBaseUnit(l.item, typed.value, l.unit) : null });
    }
    function chooseType(t) {
        setDocType(t);
        if (t === 'Invoice' && openQuote) { setOpenQuote(false); setPickCustomer(true); }
    }

    async function submit() {
        if (!hasBuyer) { toast.error(isQuote ? 'Choose the customer, or make it an open quote.' : 'Choose the customer.'); return; }
        if (!lines.length) { toast.error('Add at least one item.'); return; }
        if (lines.some(l => !(Number(l.qty) > 0))) { toast.error('Every item needs a quantity.'); return; }
        if (badPrices.length) { toast.error(`Check the price of ${badPrices[0]}.`); return; }
        if (unpricedForQuote.length) { toast.error(unpricedQuoteMessage(unpricedForQuote)); return; }
        setBusy(true);
        const r = await api('/api/cloud/field/documents', {
            method: 'POST',
            body: {
                docType,
                ...(customer ? { clientId: customer._id } : { openQuote: true }),
                visitId: visitId || undefined,
                lines: lines.map(l => ({ itemId: l.itemId, qty: l.qty, unit: l.unit, price: l.price })),
                notes,
            },
        });
        setBusy(false);
        if (!r.ok) { toast.error(r.data?.error || 'Could not save it.'); return; }
        navigator.vibrate?.(40);
        setMade(r.data.document);
    }

    if (made) {
        const madeQuote = made.docType === 'Quote';
        const who = made.customer || OPEN_QUOTE_LABEL;
        // An invoice whose prices the office still sets has no total worth showing yet.
        const worth = made.grandTotal > 0 ? money(made.grandTotal) : `${made.lines} item${made.lines === 1 ? '' : 's'}, priced by the office`;
        return (
            <div className="vbf-card vbf-empty vbf-made">
                <span className="vbf-empty__icon" aria-hidden="true">{madeQuote ? '📨' : '⏳'}</span>
                <h1 className="vbf-top__title">{madeQuote ? `Quote ${made.docNumber} is ready` : 'Sent to the office'}</h1>
                <p>{madeQuote ? `${who} · ${worth}. ${made.openQuote ? 'Share it with anyone who asked for prices.' : 'Share it with them now.'}` : `${who} · ${worth}. The office checks and issues it; you will get a notice when it is approved.`}</p>
                {made.link && (
                    <>
                        <ShareButtons doc={made} businessName={me?.business?.name} />
                        <a className="vbf-btn vbf-btn--ghost vbf-btn--block" href={made.link} target="_blank" rel="noopener noreferrer">Open it</a>
                    </>
                )}
                {visitId ? <Link className="vbf-btn vbf-btn--ghost vbf-btn--block" href={`/cloud/field/visit/${visitId}`}>Back to the visit</Link> : <Link className="vbf-btn vbf-btn--ghost vbf-btn--block" href="/cloud/field/sell">See all quotes and invoices</Link>}
            </div>
        );
    }

    const matches = (places || []).filter(p => !cq.trim() || p.name.toLowerCase().includes(cq.trim().toLowerCase())).slice(0, 40);

    return (
        <>
            <div className="vbf-top">
                <button type="button" className="vbf-icon-btn" onClick={() => (visitId ? router.push(`/cloud/field/visit/${visitId}`) : router.push('/cloud/field/sell'))} aria-label="Back"><ArrowLeft size={20} aria-hidden="true" /></button>
                <h1 className="vbf-top__title">New {isQuote ? 'quote' : 'invoice'}</h1>
            </div>

            <div className="vbf-seg" role="radiogroup" aria-label="Document" style={{ alignSelf: 'flex-start' }}>
                {['Quote', 'Invoice'].map(t => (
                    <button key={t} type="button" role="radio" aria-checked={docType === t} className={docType === t ? 'is-active' : ''} onClick={() => chooseType(t)}>{t}</button>
                ))}
            </div>
            {!isQuote && <p className="vbf-muted">An invoice goes to the office for approval before it is issued.</p>}

            <section className="vbf-card">
                <h2 className="vbf-card__title">Customer</h2>
                {openQuote && isQuote ? (
                    <div className="vbf-contact">
                        <span className="vbf-list__icon" aria-hidden="true">📄</span>
                        <div className="vbf-contact__main">
                            <span className="vbf-contact__name">{OPEN_QUOTE_LABEL}</span>
                            <span className="vbf-contact__meta">No customer on it: your company&apos;s details, the items and the prices.</span>
                        </div>
                        <button type="button" className="vbf-btn vbf-btn--sm" onClick={() => { setOpenQuote(false); setPickCustomer(true); }}>Add one</button>
                    </div>
                ) : customer && !pickCustomer ? (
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
                                    <button type="button" className="vbf-list__item" onClick={() => { setCustomerId(p._id); setOpenQuote(false); setPickCustomer(false); setCq(''); }}>
                                        <span className="vbf-list__icon" aria-hidden="true">{placeTypeOf(p.placeType).icon}</span>
                                        <span className="vbf-list__main"><span className="vbf-list__title">{p.name}</span><span className="vbf-list__sub">{p.area || p.address}</span></span>
                                    </button>
                                </li>
                            ))}
                            {places !== null && matches.length === 0 && <li className="vbf-muted" style={{ padding: '8px 4px' }}>No customer by that name.</li>}
                        </ul>
                        {isQuote && !visitId && (
                            <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => { setOpenQuote(true); setPickCustomer(false); setCq(''); }}>
                                📄 No customer: make an open quote
                            </button>
                        )}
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
                                        <span className="vbf-item__meta">{l.listRate > 0 ? `List ${money(l.listRate)} per ${l.unit}` : 'No list price'} · GST {l.item.taxRate}%{l.mrp ? ` · MRP ${money(l.mrp)}` : ''}</span>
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
                                            {l.item.units.map(u => <button key={u} type="button" role="radio" aria-checked={l.unit === u} className={l.unit === u ? 'is-active' : ''} onClick={() => setUnit(l, u)}>{u}</button>)}
                                        </div>
                                    )}
                                </div>
                                <div className="vbf-line__price">
                                    <label className="vbf-price">
                                        <span className="vbf-price__label">Price per {l.unit}, before GST</span>
                                        <span className={`vbf-price__box${l.badPrice || (isQuote && !(l.rate > 0)) ? ' is-bad' : ''}`}>
                                            <span aria-hidden="true">₹</span>
                                            <input
                                                inputMode="decimal"
                                                value={l.price}
                                                placeholder={isQuote ? 'Enter a price' : 'Office sets it'}
                                                onChange={e => setPrice(l, e.target.value)}
                                                aria-label={`Price per ${l.unit} of ${l.item.name}, before GST`}
                                            />
                                        </span>
                                    </label>
                                    <span className="vbf-line__amt">{l.rate > 0 ? money((Number(l.qty) || 0) * l.rate) : <span className="vbf-muted">{isQuote ? 'Needs a price' : 'Priced by the office'}</span>}</span>
                                </div>
                                {l.badPrice && <p className="vbf-line__note is-warn">Enter an amount above zero.</p>}
                                {!l.badPrice && l.aboveMrp && <p className="vbf-line__note is-warn">With GST this is above the MRP of {money(l.mrp)}.</p>}
                                {!l.badPrice && !l.aboveMrp && l.belowList && <p className="vbf-line__note">Below the list price of {money(l.listRate)}. The office will see it.</p>}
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
                <input className="vbf-input" type="search" placeholder="Search products: needle, CVC kit, cannula…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search products" />
                {brands.length > 1 && (
                    <div className="vbf-row vbf-brands" role="radiogroup" aria-label="Brand">
                        <button type="button" role="radio" aria-checked={!chosen} className={`vbf-chip${!chosen ? ' is-active' : ''}`} onClick={() => setBrand('')}>All brands</button>
                        {brands.map(b => (
                            <button key={b.brand} type="button" role="radio" aria-checked={chosen === b.brand} className={`vbf-chip${chosen === b.brand ? ' is-active' : ''}`} onClick={() => setBrand(chosen === b.brand ? '' : b.brand)}>{b.brand} ({b.count})</button>
                        ))}
                    </div>
                )}
                {catalog === null ? <p className="vbf-muted">Loading the catalog…</p> : (
                    <ul className="vbf-items">
                        {results.map(i => {
                            const inCart = cart.some(c => c.itemId === i.itemId);
                            return <ProductCard key={i.itemId} item={i} active={inCart} action={<button type="button" className="vbf-btn vbf-btn--sm" onClick={() => add(i)} disabled={inCart}>{inCart ? 'Added' : 'Add'}</button>} />;
                        })}
                        {results.length === 0 && <li className="vbf-muted">No product matches that.</li>}
                    </ul>
                )}
            </section>

            <label className="vbf-field">
                <span className="vbf-label">Note on the {isQuote ? 'quote' : 'invoice'} (optional)</span>
                <textarea className="vbf-textarea" rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
            </label>

            <div className="vbf-cta">
                {badPrices.length > 0 && <p className="vbf-cta__hint" role="status">Check the price of {badPrices.slice(0, 2).join(', ')}.</p>}
                {!badPrices.length && unpricedForQuote.length > 0 && <p className="vbf-cta__hint" role="status">{unpricedQuoteMessage(unpricedForQuote)}</p>}
                {!isQuote && someUnpriced && !badPrices.length && <p className="vbf-cta__hint">The office sets the price of items without one when it issues the invoice.</p>}
                <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" onClick={submit} disabled={busy || !hasBuyer || !lines.length || unpricedForQuote.length > 0 || badPrices.length > 0}>
                    {busy ? 'Saving…' : isQuote ? `Send quote · ${money(calc.totals.grandTotal)}` : someUnpriced ? 'Send for approval' : `Send for approval · ${money(calc.totals.grandTotal)}`}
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
