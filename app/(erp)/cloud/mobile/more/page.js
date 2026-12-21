'use client';
/**
 * More: the hospital and clinic book (every place the team works, with its
 * visits and open follow-ups), installing the app, the full dashboard, and
 * signing out.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Search, ExternalLink, LogOut, ChevronRight } from 'lucide-react';
import { useMobile } from '@/components/mobile/MobileShell';
import { get } from '@/components/mobile/api';
import { IosSteps, isIOS, isStandalone } from '@/components/mobile/InstallPrompt';
import { placeTypeOf, outcomeLabel, dayLabel } from '@/components/field/fmt';

const noop = () => () => {};
const platformNow = () => (isStandalone() ? 'installed' : isIOS() ? 'ios' : 'other');

export default function MorePage() {
    const { user, signOut } = useMobile();
    const platform = useSyncExternalStore(noop, platformNow, () => 'other');
    const [book, setBook] = useState({ status: 'loading', places: [], error: '' });
    const [q, setQ] = useState('');
    const [type, setType] = useState('');

    useEffect(() => {
        let alive = true;
        get('/api/cloud/erp/field/book').then(r => {
            if (!alive) return;
            if (!r.ok) setBook({ status: 'error', places: [], error: r.data?.error || 'Could not load the hospital book.' });
            else setBook({ status: 'ready', places: r.data.places || [], error: '' });
        });
        return () => { alive = false; };
    }, []);

    const text = q.trim().toLowerCase();
    const shown = useMemo(() => book.places
        .filter(p => (!type || p.placeType === type) && (!text || `${p.name} ${p.area} ${p.address}`.toLowerCase().includes(text)))
        .sort((a, b) => (b.lastVisit?.date || '').localeCompare(a.lastVisit?.date || '') || a.name.localeCompare(b.name)), [book.places, type, text]);
    const types = [...new Set(book.places.map(p => p.placeType))];
    const visited = book.places.filter(p => p.visits > 0).length;
    const follow = book.places.filter(p => p.followUp).length;

    return (
        <>
            <header className="vbm-top">
                <div>
                    <p className="vbm-top__brand">VelBiz · {user?.businessName}</p>
                    <h1 className="vbm-top__title">Hospitals &amp; clinics</h1>
                </div>
                {book.status === 'ready' && <p className="vbm-top__updated">{book.places.length} places · {visited} visited{follow ? ` · ${follow} to follow up` : ''}</p>}
            </header>

            <label className="vbf-search vbm-search">
                <Search size={18} aria-hidden="true" />
                <input className="vbf-input" type="search" placeholder="Name, area or street" value={q} onChange={e => setQ(e.target.value)} aria-label="Search hospitals and clinics" />
            </label>
            {types.length > 1 && (
                <div className="vbm-filters" role="tablist" aria-label="Type">
                    <button type="button" role="tab" aria-selected={!type} className={`vbf-chip${!type ? ' is-active' : ''}`} onClick={() => setType('')}>All</button>
                    {types.map(t => <button key={t} type="button" role="tab" aria-selected={type === t} className={`vbf-chip${type === t ? ' is-active' : ''}`} onClick={() => setType(t)}>{placeTypeOf(t).icon} {placeTypeOf(t).label}</button>)}
                </div>
            )}
            {book.status === 'loading' && <div className="vbm-skeleton" aria-busy="true"><div /><div /></div>}
            {book.status === 'error' && <p className="vbm-error" role="alert">{book.error}</p>}
            <ul className="vbm-places">
                {shown.map(p => (
                    <li key={p._id}>
                        <Link className="vbm-placerow" href={`/cloud/mobile/more/place/${p._id}`}>
                            <span className="vbm-placerow__icon" aria-hidden="true">{placeTypeOf(p.placeType).icon}</span>
                            <span className="vbm-placerow__main">
                                <span className="vbm-placerow__name">{p.name}</span>
                                <span className="vbm-placerow__meta">
                                    {[p.area, p.visits ? `${p.visits} visit${p.visits === 1 ? '' : 's'}` : 'Not visited yet', p.lastVisit ? `last ${dayLabel(p.lastVisit.date)}${p.lastVisit.outcome ? `, ${outcomeLabel(p.lastVisit.outcome).toLowerCase()}` : ''}` : '', p.nextVisit ? `next ${dayLabel(p.nextVisit.date)}` : ''].filter(Boolean).join(' · ')}
                                </span>
                                {p.followUp && <span className="vbf-pill vbf-pill--warn vbm-placerow__pill">Follow up{p.followUp.due ? ` by ${dayLabel(p.followUp.due)}` : ''}</span>}
                            </span>
                            <ChevronRight size={18} aria-hidden="true" className="vbm-placerow__chev" />
                        </Link>
                    </li>
                ))}
            </ul>

            <section className="vbf-card" aria-labelledby="vbm-install-h">
                <h2 id="vbm-install-h" className="vbf-card__title">The app on your phone</h2>
                {platform === 'installed' && <p className="vbf-muted">Installed. VelBiz opens from its own icon on your home screen.</p>}
                {platform === 'ios' && <IosSteps />}
                {platform === 'other' && (
                    <p className="vbf-muted">On Android, open the Chrome menu (⋮) and tap <strong>Install app</strong> or <strong>Add to Home screen</strong>. On an iPhone, open this page in Safari and use Share, then Add to Home Screen.</p>
                )}
            </section>

            <section className="vbf-card vbm-account" aria-label="Account">
                <p><strong>{user?.name || user?.username}</strong><br /><span className="vbf-muted">{user?.username} · {user?.role === 'owner' ? 'Owner' : 'Admin'}</span></p>
                <div className="vbf-row">
                    <a className="vbf-btn vbf-btn--sm" href="/cloud/dashboard" target="_blank" rel="noopener noreferrer"><ExternalLink size={15} aria-hidden="true" /> Full dashboard</a>
                    <button type="button" className="vbf-btn vbf-btn--sm vbf-btn--ghost" onClick={signOut}><LogOut size={15} aria-hidden="true" /> Sign out</button>
                </div>
            </section>
        </>
    );
}
