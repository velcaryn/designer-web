'use client';
/**
 * The dashboard's bell: field visits completed or skipped, days started and
 * ended, and invoices from the field waiting for approval.
 *
 * It polls /api/cloud/notifications every 30 seconds. Anything new that
 * arrives while the tab is in the background raises a browser notification
 * (once the user has allowed them in Config, Alerts); while the tab is in
 * front it shows as a toast instead.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'react-hot-toast';
import { Bell } from 'lucide-react';
import './bell.css';

const POLL_MS = 30000;

function ago(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export default function NotificationBell() {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [items, setItems] = useState([]);
    const [unread, setUnread] = useState(0);
    const seen = useRef(null); // ids already shown, null until the first load
    const boxRef = useRef(null);

    const load = useCallback(async () => {
        try {
            const res = await fetch('/api/cloud/notifications', { cache: 'no-store' });
            if (!res.ok) return;
            const data = await res.json();
            const list = data.notifications || [];
            setItems(list);
            setUnread(data.unread || 0);
            if (seen.current === null) {
                seen.current = new Set(list.map(n => n._id));
                return;
            }
            const fresh = list.filter(n => !n.read && !seen.current.has(n._id)).reverse();
            for (const n of fresh) {
                seen.current.add(n._id);
                if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                    try {
                        const pop = new Notification(n.title, { body: n.body, tag: n._id });
                        pop.onclick = () => { window.focus(); if (n.link) router.push(n.link); pop.close(); };
                    } catch { /* some browsers only allow notifications from a service worker */ }
                } else if (!document.hidden) {
                    toast(n.title, { icon: '🔔', duration: 5000 });
                }
            }
        } catch { /* offline: the next poll tries again */ }
    }, [router]);

    useEffect(() => {
        load();
        const t = setInterval(load, POLL_MS);
        const onVisible = () => { if (!document.hidden) load(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
    }, [load]);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false); };
        const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('pointerdown', onDown);
        document.addEventListener('keydown', onKey);
        return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
    }, [open]);

    async function markRead(body) {
        await fetch('/api/cloud/notifications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
        load();
    }

    function openItem(n) {
        if (!n.read) markRead({ ids: [n._id] });
        setOpen(false);
        if (n.link) router.push(n.link);
    }

    return (
        <div className="vbell" ref={boxRef}>
            <button
                type="button"
                className={`vbell-btn${open ? ' is-open' : ''}`}
                onClick={() => setOpen(o => !o)}
                aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
                aria-expanded={open}
            >
                <Bell size={18} aria-hidden="true" />
                {unread > 0 && <span className="vbell-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
            </button>
            {open && (
                <div className="vbell-panel" role="dialog" aria-label="Notifications">
                    <div className="vbell-head">
                        <strong>Notifications</strong>
                        {unread > 0 && <button type="button" className="vbell-link" onClick={() => markRead({ all: true })}>Mark all read</button>}
                    </div>
                    {items.length === 0 ? (
                        <p className="vbell-empty">Nothing yet. Visits from the field app will show here as they happen.</p>
                    ) : (
                        <ul className="vbell-list">
                            {items.map(n => (
                                <li key={n._id}>
                                    <button type="button" className={`vbell-item${n.read ? '' : ' is-unread'}`} onClick={() => openItem(n)}>
                                        <span className="vbell-item__title">{n.title}</span>
                                        {n.body && <span className="vbell-item__body">{n.body}</span>}
                                        <span className="vbell-item__time">{ago(n.createdAt)}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
}
