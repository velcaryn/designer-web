'use client';
/**
 * Stock & prices: every item with what is in stock (pieces and boxes), the
 * selling price, MRP, GST and cost, and its batches by expiry, earliest
 * first. Search by name; narrow by brand. Prices are changed in the
 * dashboard.
 */
import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { get } from '@/components/mobile/api';
import { formatRupees } from '@/components/field/fmt';

function packs(qty, item) {
    const n = Number(qty) || 0;
    const per = Number(item.unitsPerPack) || 0;
    const unit = item.unit || 'Pcs';
    if (per > 1) {
        const boxes = Math.floor(n / per);
        const rest = n - boxes * per;
        return `${n.toLocaleString('en-IN')} ${unit} · ${boxes} ${item.packUnit || 'Box'}${rest ? ` + ${rest}` : ''}`;
    }
    return `${n.toLocaleString('en-IN')} ${unit}`;
}

const expiry = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

export default function StockPage() {
    const [state, setState] = useState({ status: 'loading', items: [], levels: [], batches: [], error: '' });
    const [q, setQ] = useState('');
    const [brand, setBrand] = useState('');
    const [open, setOpen] = useState(null);

    useEffect(() => {
        let alive = true;
        Promise.all([get('/api/cloud/items'), get('/api/cloud/erp/inventory/stock')]).then(([i, s]) => {
            if (!alive) return;
            if (!i.ok) { setState({ status: 'error', items: [], levels: [], batches: [], error: i.data?.error || 'Could not load the items.' }); return; }
            setState({ status: 'ready', items: i.data.items || [], levels: s.ok ? s.data.stockLevels || [] : [], batches: s.ok ? s.data.batchLevels || [] : [], error: '' });
        });
        return () => { alive = false; };
    }, []);

    const rows = useMemo(() => {
        const qty = new Map();
        for (const l of state.levels) qty.set(l.itemId, (qty.get(l.itemId) || 0) + (Number(l.qty) || 0));
        return state.items.map(it => ({ ...it, qty: qty.get(it.itemId) || 0, batches: state.batches.filter(b => b.itemId === it.itemId && b.qty > 0) }))
            .sort((a, b) => (b.qty > 0) - (a.qty > 0) || a.name.localeCompare(b.name));
    }, [state]);

    const brands = useMemo(() => [...new Set(rows.map(r => r.manufacturer).filter(Boolean))].sort(), [rows]);
    const text = q.trim().toLowerCase();
    const shown = rows.filter(r => (!brand || r.manufacturer === brand) && (!text || `${r.name} ${r.manufacturer || ''} ${r.hsnCode || ''}`.toLowerCase().includes(text)));
    const inStock = rows.filter(r => r.qty > 0).length;

    return (
        <>
            <header className="vbm-top">
                <div>
                    <p className="vbm-top__brand">VelBiz · Stock</p>
                    <h1 className="vbm-top__title">Stock &amp; prices</h1>
                </div>
                {state.status === 'ready' && <p className="vbm-top__updated">{inStock} of {rows.length} in stock</p>}
            </header>
            <label className="vbf-search vbm-search">
                <Search size={18} aria-hidden="true" />
                <input className="vbf-input" type="search" placeholder="Item, brand or HSN" value={q} onChange={e => setQ(e.target.value)} aria-label="Search items" />
            </label>
            {brands.length > 1 && (
                <div className="vbm-filters" role="tablist" aria-label="Brand">
                    <button type="button" role="tab" aria-selected={!brand} className={`vbf-chip${!brand ? ' is-active' : ''}`} onClick={() => setBrand('')}>All brands</button>
                    {brands.map(b => <button key={b} type="button" role="tab" aria-selected={brand === b} className={`vbf-chip${brand === b ? ' is-active' : ''}`} onClick={() => setBrand(b)}>{b}</button>)}
                </div>
            )}
            {state.status === 'loading' && <div className="vbm-skeleton" aria-busy="true"><div /><div /><div /></div>}
            {state.status === 'error' && <p className="vbm-error" role="alert">{state.error}</p>}
            {state.status === 'ready' && shown.length === 0 && <div className="vbf-empty"><p>No item matches.</p></div>}
            <ul className="vbm-itemlist">
                {shown.map(r => {
                    const per = Number(r.unitsPerPack) || 0;
                    const isOpen = open === r.itemId;
                    return (
                        <li key={r._id} className={`vbf-card vbm-item${r.qty > 0 ? '' : ' is-out'}`}>
                            <button type="button" className="vbm-item__head" onClick={() => setOpen(o => (o === r.itemId ? null : r.itemId))} aria-expanded={isOpen}>
                                <span className="vbm-item__name">{r.name}</span>
                                <span className="vbm-item__meta">{[r.manufacturer, r.hsnCode ? `HSN ${r.hsnCode}` : '', per > 1 ? `${per} ${r.unit || 'Pcs'} a ${r.packUnit || 'Box'}` : ''].filter(Boolean).join(' · ')}</span>
                                <span className={`vbm-item__stock${r.qty > 0 ? '' : ' is-out'}`}>{r.qty > 0 ? packs(r.qty, r) : 'Out of stock'}</span>
                            </button>
                            <dl className="vbm-prices">
                                <div><dt>Price</dt><dd>{Number(r.defaultUnitPrice) > 0 ? <>{formatRupees(r.defaultUnitPrice)}<small>/{r.unit || 'Pcs'}</small></> : 'Not set'}</dd></div>
                                <div><dt>MRP</dt><dd>{r.mrp ? formatRupees(r.mrp) : '-'}</dd></div>
                                <div><dt>GST</dt><dd>{Number.isFinite(Number(r.taxRate)) ? `${Number(r.taxRate)}%` : '-'}</dd></div>
                                {per > 1 && Number(r.defaultUnitPrice) > 0 && <div><dt>{r.packUnit || 'Box'}</dt><dd>{formatRupees(Number(r.defaultUnitPrice) * per)}</dd></div>}
                            </dl>
                            {isOpen && (
                                <div className="vbm-item__more">
                                    {Number(r.costPrice) > 0 && Number(r.defaultUnitPrice) > 0 && <p className="vbf-muted">Cost {formatRupees(r.costPrice)}/{r.unit || 'Pcs'} · margin {Math.round(((Number(r.defaultUnitPrice) - Number(r.costPrice)) / Number(r.defaultUnitPrice)) * 100)}%</p>}
                                    {r.batches.length > 0 ? (
                                        <ul className="vbm-batches">
                                            {r.batches.map(b => (
                                                <li key={`${b.batchNo}-${b.warehouseId}`}>
                                                    <span>Batch <strong>{b.batchNo || '-'}</strong>{b.expiryDate ? ` · exp ${expiry(b.expiryDate)}` : ''}</span>
                                                    <span className={b.status === 'expired' || b.status === 'expiring' ? 'vbm-warn-text' : ''}>{packs(b.qty, r)}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : <p className="vbf-muted">No batches recorded.</p>}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </>
    );
}
