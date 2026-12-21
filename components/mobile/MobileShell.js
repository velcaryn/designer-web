'use client';
/**
 * VelBiz Mobile's frame: the session (its own sign-in screen, so an installed
 * app never leaves its window), the bottom tabs, the install prompt, and the
 * field board that Live and Map share.
 *
 * The board is loaded here, not in the pages, so moving between Live and Map
 * is instant and both show the same moment. It refreshes every 30 seconds
 * while the app is on screen, and at once when it comes back to the front.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Activity, Map as MapIcon, ReceiptText, Boxes, Menu } from 'lucide-react';
import { get, SIGNED_OUT_EVENT } from './api';
import InstallPrompt from './InstallPrompt';
import { istDayKey } from '@/lib/cloud/field/geo';
import '@/components/field/field.css';
import './mobile.css';

const MobileContext = createContext(null);
export function useMobile() { return useContext(MobileContext); }

const TABS = [
    { href: '/cloud/mobile', label: 'Live', icon: Activity, exact: true },
    { href: '/cloud/mobile/map', label: 'Map', icon: MapIcon },
    { href: '/cloud/mobile/sales', label: 'Sales', icon: ReceiptText },
    { href: '/cloud/mobile/stock', label: 'Stock', icon: Boxes },
    { href: '/cloud/mobile/more', label: 'More', icon: Menu },
];

const REFRESH_MS = 30000;
const ADMIN_ROLES = new Set(['owner', 'admin']);

/** The device id the sign-in route keys a field login's phone on; harmless for an owner. */
function deviceId() {
    try {
        let id = window.localStorage.getItem('vbf-device-id');
        if (!id) {
            id = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
            window.localStorage.setItem('vbf-device-id', id);
        }
        return id;
    } catch {
        return '';
    }
}

function SignIn({ onSignedIn, notice }) {
    const [form, setForm] = useState({ username: '', password: '' });
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    async function submit(e) {
        e.preventDefault();
        setError('');
        setBusy(true);
        try {
            const res = await fetch('/api/cloud/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: form.username.trim(), password: form.password, deviceId: deviceId() }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) { setError(data.error || 'Wrong username or password.'); return; }
            // A rep's login belongs in the field app, with its own headers: a full load.
            if (data.user?.role === 'field') { window.location.replace('/cloud/field'); return; }
            onSignedIn();
        } catch {
            setError('No signal. Check your connection and try again.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="vbf vbm-signin">
            <div className="vbm-signin__card">
                <div className="vbm-signin__mark" aria-hidden="true">V</div>
                <h1 className="vbm-signin__title">VelBiz Mobile</h1>
                <p className="vbm-signin__sub">The field team live, with sales, stock and prices.</p>
                {notice && <p className="vbm-signin__notice" role="status">{notice}</p>}
                <form onSubmit={submit} className="vbm-signin__form">
                    <label className="vbf-label" htmlFor="vbm-user">Username</label>
                    <input id="vbm-user" className="vbf-input" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                        value={form.username} onChange={e => setForm(f => ({ ...f, username: e.target.value }))} required />
                    <label className="vbf-label" htmlFor="vbm-pass">Password</label>
                    <input id="vbm-pass" className="vbf-input" type="password" autoComplete="current-password"
                        value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} required />
                    {error && <p className="vbm-signin__error" role="alert">{error}</p>}
                    <button type="submit" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
                </form>
            </div>
        </div>
    );
}

export default function MobileShell({ children }) {
    const pathname = usePathname();
    const [session, setSession] = useState({ status: 'loading', user: null, notice: '' });
    const [date, setDate] = useState(() => istDayKey());
    const [board, setBoard] = useState({ status: 'idle', data: null, details: {}, at: null, error: '' });
    const asked = useRef(0);

    const loadSession = useCallback(async () => {
        const r = await get('/api/cloud/auth');
        if (!r.ok || !r.data?.authenticated) { setSession({ status: 'signed_out', user: null, notice: '' }); return; }
        const user = r.data.user;
        if (user.role === 'field') { window.location.replace('/cloud/field'); return; }
        if (!ADMIN_ROLES.has(user.role || 'owner')) { setSession({ status: 'not_admin', user, notice: '' }); return; }
        const theme = await get('/api/cloud/theme');
        if (theme.ok && theme.data?.theme) document.documentElement.dataset.theme = theme.data.theme;
        setSession({ status: 'ready', user, notice: '' });
    }, []);

    useEffect(() => {
        // The session is read from the server; nothing to set before it answers.
        loadSession(); // eslint-disable-line react-hooks/set-state-in-effect
        const ended = () => setSession({ status: 'signed_out', user: null, notice: 'Your session ended. Please sign in again.' });
        window.addEventListener(SIGNED_OUT_EVENT, ended);
        return () => { window.removeEventListener(SIGNED_OUT_EVENT, ended); delete document.documentElement.dataset.theme; };
    }, [loadSession]);

    /** The board for `date`, and each visit's details. A later answer always wins. */
    const loadBoard = useCallback(async (day) => {
        const ticket = ++asked.current;
        setBoard(b => ({ ...b, status: b.data && b.data.date === day ? 'refreshing' : 'loading', error: '' }));
        const [r, d] = await Promise.all([
            get(`/api/cloud/erp/field/board?date=${day}`),
            get(`/api/cloud/erp/field/board/details?date=${day}`),
        ]);
        if (ticket !== asked.current) return;
        if (!r.ok) { setBoard(b => ({ ...b, status: 'error', error: r.data?.error || 'Could not load the field team.' })); return; }
        setBoard({ status: 'ready', data: r.data, details: d.ok ? d.data.details || {} : {}, at: new Date(), error: '' });
    }, []);

    useEffect(() => {
        if (session.status !== 'ready') return undefined;
        loadBoard(date); // eslint-disable-line react-hooks/set-state-in-effect
        // Only today moves; an earlier day is read once.
        if (date !== istDayKey()) return undefined;
        const tick = () => { if (!document.hidden) loadBoard(date); };
        const t = setInterval(tick, REFRESH_MS);
        document.addEventListener('visibilitychange', tick);
        window.addEventListener('online', tick);
        return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); window.removeEventListener('online', tick); };
    }, [session.status, date, loadBoard]);

    async function signOut() {
        await fetch('/api/cloud/auth', { method: 'DELETE', credentials: 'same-origin' }).catch(() => {});
        setBoard({ status: 'idle', data: null, details: {}, at: null, error: '' });
        setSession({ status: 'signed_out', user: null, notice: '' });
    }

    if (session.status === 'loading') {
        return <div className="vbf vbf-boot" aria-busy="true"><div className="vbf-boot__mark" aria-hidden="true" /><p>Opening VelBiz…</p></div>;
    }
    if (session.status === 'signed_out') {
        return <SignIn notice={session.notice} onSignedIn={() => { setSession({ status: 'loading', user: null, notice: '' }); loadSession(); }} />;
    }
    if (session.status === 'not_admin') {
        return (
            <div className="vbf vbf-boot">
                <p className="vbf-boot__error" role="alert">VelBiz Mobile is for the business owners and admins. Your login opens the full dashboard.</p>
                <a className="vbf-btn vbf-btn--primary" href="/cloud/dashboard">Open the dashboard</a>
                <button type="button" className="vbf-btn vbf-btn--ghost" onClick={signOut}>Sign out</button>
            </div>
        );
    }

    const active = (t) => (t.exact ? pathname === t.href : pathname.startsWith(t.href));
    const value = { user: session.user, signOut, date, setDate, board, reload: () => loadBoard(date) };

    return (
        <MobileContext.Provider value={value}>
            <div className="vbf vbm">
                <main className="vbf-main">{children}</main>
                <nav className="vbf-tabs vbm-tabs" aria-label="VelBiz Mobile">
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
                <InstallPrompt />
            </div>
        </MobileContext.Provider>
    );
}
