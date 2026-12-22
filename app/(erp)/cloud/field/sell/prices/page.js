'use client';
/**
 * Price list: every product on the December 2026 list, searchable on the
 * phone, so the rep can answer "how much is this?" at the counter. What is in
 * stock comes first. Rates are per piece before GST, with the box price beside.
 * From a product he can start a quote with it already added.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Search, X } from 'lucide-react';
import { api } from '@/components/field/api';
import { searchCatalog, brandsOf } from '@/components/field/catalogSearch';
import ProductCard from '@/components/field/ProductCard';

const PAGE = 40;

export default function FieldPrices() {
    const [catalog, setCatalog] = useState(null);
    const [error, setError] = useState('');
    const [q, setQ] = useState('');
    const [brand, setBrand] = useState('');
    const [shown, setShown] = useState(PAGE);

    useEffect(() => {
        api('/api/cloud/field/catalog').then(r => {
            if (r.ok) setCatalog(r.data.items || []);
            else { setCatalog([]); setError(r.offline ? 'No signal. The price list needs a connection.' : (r.data?.error || 'Could not load the price list.')); }
        });
    }, []);

    // The brands that have something for what is typed, each with how many.
    const matches = useMemo(() => searchCatalog(catalog, q), [catalog, q]);
    const brands = useMemo(() => brandsOf(matches), [matches]);
    const chosen = brands.some(b => b.brand === brand) ? brand : '';
    const results = useMemo(() => (chosen ? matches.filter(i => i.manufacturer === chosen) : matches), [matches, chosen]);
    useEffect(() => { setShown(PAGE); }, [q, chosen]);
    const inStock = results.filter(i => i.stock > 0).length;

    return (
        <>
            <div className="vbf-top">
                <Link href="/cloud/field/sell" className="vbf-icon-btn" aria-label="Back to quotes and invoices"><ArrowLeft size={20} aria-hidden="true" /></Link>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <h1 className="vbf-top__title">Price list</h1>
                    <p className="vbf-top__sub">Rates per piece, before GST · in stock first</p>
                </div>
            </div>

            <div className="vbf-find">
                <Search size={18} aria-hidden="true" />
                <input className="vbf-input" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search: needle, CVC kit, cannula, drape…" aria-label="Search the price list" />
                {q && <button type="button" className="vbf-icon-btn" onClick={() => setQ('')} aria-label="Clear search"><X size={18} aria-hidden="true" /></button>}
            </div>

            {brands.length > 1 && (
                <div className="vbf-row vbf-brands" role="radiogroup" aria-label="Brand">
                    <button type="button" role="radio" aria-checked={!chosen} className={`vbf-chip${!chosen ? ' is-active' : ''}`} onClick={() => setBrand('')}>All brands ({matches.length})</button>
                    {brands.map(b => (
                        <button key={b.brand} type="button" role="radio" aria-checked={chosen === b.brand} className={`vbf-chip${chosen === b.brand ? ' is-active' : ''}`} onClick={() => setBrand(chosen === b.brand ? '' : b.brand)}>{b.brand} ({b.count})</button>
                    ))}
                </div>
            )}

            {error && <div className="vbf-flag" role="alert">{error}</div>}
            {catalog === null && <div className="vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /></div>}
            {catalog && !error && (
                <p className="vbf-muted" role="status">{results.length} product{results.length === 1 ? '' : 's'}{inStock ? ` · ${inStock} in stock` : ''}</p>
            )}
            <ul className="vbf-items">
                {results.slice(0, shown).map(i => (
                    <ProductCard key={i.itemId} item={i} action={<Link className="vbf-btn vbf-btn--sm" href={`/cloud/field/sell/new?type=Quote&add=${encodeURIComponent(i.itemId)}`}>＋ Quote it</Link>} />
                ))}
            </ul>
            {catalog && results.length === 0 && !error && (
                <div className="vbf-empty"><span className="vbf-empty__icon" aria-hidden="true">🔎</span><p>No product matches that. Try one word, like &quot;needle&quot;.</p></div>
            )}
            {results.length > shown && <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={() => setShown(n => n + PAGE)}>Show more ({results.length - shown} left)</button>}
        </>
    );
}
