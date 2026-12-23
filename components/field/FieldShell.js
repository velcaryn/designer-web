'use client';
/**
 * The field app's frame: checks the session (a rep only; anyone else goes
 * to the dashboard), loads who the rep is (from the phone's copy first, see
 * cache.js), holds the bottom tabs, and sends any taps that were kept on the
 * phone while there was no signal.
 */
import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Toaster, toast } from 'react-hot-toast';
import { History, House, ReceiptText, UserRound } from 'lucide-react';
import { api } from './api';
import { flushQueue, queueServerSnapshot, queueSnapshot, subscribeQueue } from './queue';
import { isLocalhost } from './location';
import { cachedMe, saveMe, clearCache } from './cache';
import SimulateLocation from './SimulateLocation';
import './field.css';

const FieldContext = createContext(null);
export function useField() { return useContext(FieldContext); }

const TABS = [
    { href: '/cloud/field', label: 'Today', icon: House, exact: true },
    { href: '/cloud/field/sell', label: 'Sell', icon: ReceiptText },
    { href: '/cloud/field/history', label: 'History', icon: History },
    { href: '/cloud/field/me', label: 'Me', icon: UserRound },
];

const NOTICE_KEY = 'vbf_location_notice_v1';

export default function FieldShell({ children }) {
    const pathname = usePathname();
    const [state, setState] = useState({ status: 'loading', me: null, error: '' });
    const [refreshKey, setRefreshKey] = useState(0);
    const pending = useSyncExternalStore(subscribeQueue, queueSnapshot, queueServerSnapshot);
    const [notice, setNotice] = useState(false);
    const [local, setLocal] = useState(false);

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);

    /*
     * Opening the app: from the copy kept on the phone when there is one, so
     * today's plan shows at once, and from the server in the background. The
     * server's answer still decides: a session that ended goes to sign-in
     * (api.js), and someone who is not field staff goes to the dashboard.
     */
    useEffect(() => {
        let alive = true;
        const ready = (me) => {
            if (me.theme) document.documentElement.dataset.theme = me.theme;
            setState({ status: 'ready', me, error: '' });
            setNotice(window.localStorage.getItem(NOTICE_KEY) !== '1');
            setLocal(isLocalhost());
        };
        const kept = cachedMe();
        if (kept) ready(kept);
        (async () => {
            const me = await api('/api/cloud/field/me');
            if (!alive) return;
            // A 401 has already gone to the sign-in page, with its reason (api.js).
            if (me.status === 401) { clearCache(); return; }
            if (me.status === 403 && me.data?.code === 'not_field') { clearCache(); window.location.replace('/cloud/dashboard'); return; }
            if (!me.ok) {
                // No signal with a kept copy: carry on with it; the taps queue.
                if (kept && me.offline) return;
                setState({ status: 'error', me: null, error: me.data?.error || 'The field app could not start.' });
                return;
            }
            saveMe(me.data);
            ready(me.data);
        })();
        return () => { alive = false; delete document.documentElement.dataset.theme; };
    }, []);

    // Taps kept while offline: send them when the signal is back.
    useEffect(() => {
        if (state.status !== 'ready') return undefined;
        const flush = async () => {
            const done = await flushQueue();
            if (!done.length) return;
            for (const { item, result } of done) {
                if (result.ok) toast.success(`${item.label}: sent.`);
                else toast.error(`${item.label}: ${result.data?.error || 'not accepted'}. Please do it again.`, { duration: 7000 });
            }
            refresh();
        };
        flush();
        const t = setInterval(flush, 20000);
        window.addEventListener('online', flush);
        return () => { clearInterval(t); window.removeEventListener('online', flush); };
    }, [state.status, refresh]);

    async function signOut() {
        clearCache();
        await fetch('/api/cloud/auth', { method: 'DELETE' }).catch(() => {});
        window.location.replace('/cloud/login');
    }

    if (state.status === 'loading') {
        return <div className="vbf vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /><p>Opening your day…</p></div>;
    }
    if (state.status === 'error') {
        return (
            <div className="vbf vbf-boot">
                <p className="vbf-boot__error" role="alert">{state.error}</p>
                <button type="button" className="vbf-btn vbf-btn--primary" onClick={() => window.location.reload()}>Try again</button>
                <button type="button" className="vbf-btn vbf-btn--ghost" onClick={signOut}>Sign out</button>
            </div>
        );
    }

    // The Map opens from Today and belongs to it.
    const active = (t) => (t.exact ? pathname === t.href || (t.href === '/cloud/field' && pathname.startsWith('/cloud/field/map')) : pathname.startsWith(t.href));

    return (
        <FieldContext.Provider value={{ me: state.me, refreshKey, refresh, pending, signOut }}>
            <div className="vbf">
                <Toaster
                    position="top-center"
                    toastOptions={{ className: 'vbf-toast', duration: 3500 }}
                    containerStyle={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
                />
                {pending.length > 0 && (
                    <div className="vbf-offline" role="status">
                        <span aria-hidden="true">📶</span> {pending.length === 1 ? `${pending[0].label} is` : `${pending.length} taps are`} saved on this phone and will be sent when the signal is back.
                    </div>
                )}
                <main className="vbf-main">{local && <SimulateLocation />}{children}</main>
                <nav className="vbf-tabs" aria-label="Field app">
                    {TABS.map(t => {
                        const Icon = t.icon;
                        const on = active(t);
                        return (
                            <Link key={t.href} href={t.href} className={`vbf-tab${on ? ' is-active' : ''}`} aria-current={on ? 'page' : undefined}>
                                <Icon size={22} strokeWidth={on ? 2.4 : 2} aria-hidden="true" />
                                <span>{t.label}</span>
                            </Link>
                        );
                    })}
                </nav>
                {notice && (
                    <div className="vbf-sheet-wrap" role="dialog" aria-modal="true" aria-labelledby="vbf-notice-title">
                        <div className="vbf-sheet">
                            <div className="vbf-sheet__icon" aria-hidden="true">📍</div>
                            <h2 id="vbf-notice-title" className="vbf-sheet__title">About your location</h2>
                            <p className="vbf-sheet__text">
                                This app reads your location only at the moment you tap <strong>Start my day</strong>, <strong>Check in</strong>,{' '}
                                <strong>Check out</strong> and <strong>End my day</strong>. It is never tracked in between, and nothing is recorded
                                when the app is closed.
                            </p>
                            <p className="vbf-sheet__text">The Map can show where you are while you have it open. That stays on your phone and is never sent.</p>
                            <p className="vbf-sheet__text">It is used to confirm your visits and work out travel time and distance for {state.me?.business?.name || 'your company'}.</p>
                            <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--block" onClick={() => { window.localStorage.setItem(NOTICE_KEY, '1'); setNotice(false); }}>
                                Got it
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </FieldContext.Provider>
    );
}
