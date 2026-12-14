'use client';
import { useState, useEffect, useCallback } from 'react';
import { toast } from 'react-hot-toast';
import './integrationKeys.css';

/**
 * INTEGRATION KEYS: what lets Velcaryn Connect post a hospital's books into
 * this company. A key is shown once, when made, and only its last four
 * characters after that. Revoking takes a second press, and a revoked key
 * stops working on its next use.
 */

const day = d => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

async function readJson(res) {
    try { return await res.json(); } catch { return {}; }
}

export default function IntegrationKeys() {
    const [keys, setKeys] = useState(null);
    const [label, setLabel] = useState('');
    const [busy, setBusy] = useState(false);
    const [fresh, setFresh] = useState(null);
    const [copied, setCopied] = useState(false);
    const [confirming, setConfirming] = useState(null);

    const reload = useCallback(async () => {
        try {
            const res = await fetch('/api/cloud/erp/config/integrations');
            const json = await readJson(res);
            if (res.ok) setKeys(json.keys || []);
        } catch {
            // The list stays as it was.
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/cloud/erp/config/integrations');
                const json = await readJson(res);
                if (cancelled) return;
                if (res.ok) setKeys(json.keys || []);
                else { setKeys([]); toast.error(json.error || 'The keys could not be read.'); }
            } catch {
                if (!cancelled) setKeys([]);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    async function make() {
        setBusy(true);
        try {
            const res = await fetch('/api/cloud/erp/config/integrations', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ label }),
            });
            const json = await readJson(res);
            if (!res.ok) { toast.error(json.error || 'The key was not made.'); return; }
            setFresh(json);
            setCopied(false);
            setLabel('');
            await reload();
        } catch {
            toast.error('The key was not made. Check the connection.');
        } finally {
            setBusy(false);
        }
    }

    async function copy() {
        try {
            await navigator.clipboard.writeText(fresh.key);
            setCopied(true);
        } catch {
            toast.error('Copying is blocked here. Select the key and copy it by hand.');
        }
    }

    async function revoke(id) {
        setBusy(true);
        try {
            const res = await fetch(`/api/cloud/erp/config/integrations?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
            const json = await readJson(res);
            if (!res.ok) { toast.error(json.error || 'The key was not revoked.'); return; }
            toast.success('Key revoked. It stops working on its next use.');
            setConfirming(null);
            await reload();
        } catch {
            toast.error('The key was not revoked. Check the connection.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="vik">
            <p className="vik-intro">
                Velcaryn Connect can post a hospital&rsquo;s books into this company: its bills, payments and insurance
                settlements, as vouchers, each once. Make a key here and paste it into Velcaryn Connect, under
                Integrations, VelBiz Cloud. Ledgers the vouchers need are made under the right group.
            </p>

            {fresh && (
                <div className="vik-fresh" role="status">
                    <strong className="vik-fresh__title">Copy this key now. It will not be shown again.</strong>
                    <div className="vik-row">
                        <input className="vcfg-input vik-key" readOnly value={fresh.key} aria-label="The new key" onFocus={e => e.target.select()} />
                        <button type="button" className="vik-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
                    </div>
                    <button type="button" className="vik-btn vik-btn--quiet" onClick={() => setFresh(null)}>I have saved it</button>
                </div>
            )}

            <div className="vik-new">
                <label className="vcfg-label" htmlFor="vik-label">Name for a new key</label>
                <div className="vik-row">
                    <input id="vik-label" className="vcfg-input" value={label} maxLength={60} placeholder="Velcaryn Connect" onChange={e => setLabel(e.target.value)} />
                    <button type="button" className="vik-btn vik-btn--primary" onClick={make} disabled={busy}>Make a key</button>
                </div>
            </div>

            {keys === null && <p className="vik-muted">Loading the keys…</p>}
            {keys?.length === 0 && <p className="vik-muted">No keys yet.</p>}
            {keys?.length > 0 && (
                <ul className="vik-list" aria-label="Keys">
                    {keys.map(k => (
                        <li key={k._id} className={`vik-item${k.revokedAt ? ' vik-item--revoked' : ''}`}>
                            <div className="vik-item__main">
                                <span className="vik-item__label">{k.label}</span>
                                <span className="vik-item__meta">
                                    Ends in {k.last4}. Made {day(k.createdAt)}{k.createdBy ? ` by ${k.createdBy}` : ''}. {k.lastUsedAt ? `Last used ${day(k.lastUsedAt)}.` : 'Not used yet.'}{k.revokedAt ? ` Revoked ${day(k.revokedAt)}.` : ''}
                                </span>
                            </div>
                            {!k.revokedAt && (confirming === k._id
                                ? (
                                    <span className="vik-row vik-confirm">
                                        <button type="button" className="vik-btn vik-btn--danger" onClick={() => revoke(k._id)} disabled={busy}>Revoke it</button>
                                        <button type="button" className="vik-btn" onClick={() => setConfirming(null)} disabled={busy}>Keep it</button>
                                    </span>
                                )
                                : <button type="button" className="vik-btn" onClick={() => setConfirming(k._id)} disabled={busy}>Revoke</button>)}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
