'use client';
/** The rep's own notices: invoices approved or sent back, and plan changes from the office. */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Sheet from './Sheet';
import { api } from './api';

function ago(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function NoticesSheet({ onClose, onRead }) {
    const router = useRouter();
    const [items, setItems] = useState(null);
    useEffect(() => {
        api('/api/cloud/field/notifications').then(async r => {
            setItems(r.ok ? r.data.notifications || [] : []);
            if (r.ok && (r.data.notifications || []).some(n => !n.read)) {
                await api('/api/cloud/field/notifications', { method: 'POST', body: {} });
                onRead?.();
            }
        });
    }, [onRead]);
    return (
        <Sheet title="Notices" icon="🔔" onClose={onClose} tall>
            {items === null && <p className="vbf-muted">Loading…</p>}
            {items?.length === 0 && <p className="vbf-muted">Nothing yet. When the office approves or sends back an invoice, or changes your plan, it shows here.</p>}
            {items?.length > 0 && (
                <ul className="vbf-list">
                    {items.map(n => (
                        <li key={n._id}>
                            <button type="button" className={`vbf-list__item${n.read ? '' : ' is-unread'}`} onClick={() => { onClose(); if (n.link?.startsWith('/cloud/field')) router.push(n.link); }}>
                                <span className="vbf-list__main">
                                    <span className="vbf-list__title">{n.title}</span>
                                    {n.body && <span className="vbf-list__sub">{n.body}</span>}
                                    <span className="vbf-list__sub">{ago(n.createdAt)}</span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={onClose}>Close</button>
        </Sheet>
    );
}
