'use client';
/**
 * Config, Alerts: where field-sales alerts reach this admin.
 *
 * Telegram is linked per admin, not per workspace: "Connect Telegram" makes a
 * one-time code and a t.me link; the admin presses Start in Telegram, then
 * Verify here binds that chat to their own login. Browser popups need only
 * the browser's permission, asked for on a click.
 */
import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import './fieldAlerts.css';

export default function FieldAlerts() {
    const [state, setState] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState('');
    const [pending, setPending] = useState(null); // { link, code, expiresInMin }
    const [popups, setPopups] = useState('unsupported');

    useEffect(() => {
        setPopups(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
        fetch('/api/cloud/notifications/telegram')
            .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Could not load alerts.'); return d; })
            .then(setState)
            .catch(e => setError(e.message));
    }, []);

    async function call(method, body) {
        const res = await fetch('/api/cloud/notifications/telegram', {
            method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, data };
    }

    async function connect() {
        setBusy('link');
        const { ok, data } = await call('POST', { action: 'link' });
        setBusy('');
        if (!ok) return toast.error(data.error || 'Could not start the link.');
        setPending(data);
        window.open(data.link, '_blank', 'noopener');
    }

    async function verify() {
        setBusy('verify');
        const { ok, data } = await call('POST', { action: 'verify' });
        setBusy('');
        if (!ok) return toast.error(data.error || 'Not connected yet.');
        setState(data);
        setPending(null);
        toast.success('Telegram connected. A message is on its way to the chat.');
    }

    async function test() {
        setBusy('test');
        const { ok, data } = await call('POST', { action: 'test' });
        setBusy('');
        if (!ok) return toast.error(data.error || 'Could not send.');
        toast.success('Sent. Check Telegram.');
    }

    async function disconnect() {
        setBusy('unlink');
        const { ok } = await call('DELETE');
        setBusy('');
        if (!ok) return toast.error('Could not disconnect.');
        setState(s => ({ ...s, linked: false, linkedAs: '', linkedAt: null }));
    }

    async function toggle(key) {
        const prefs = { ...state.prefs, [key]: !state.prefs[key] };
        setState(s => ({ ...s, prefs }));
        const { ok, data } = await call('PUT', { prefs });
        if (!ok) { toast.error(data.error || 'Not saved.'); setState(s => ({ ...s, prefs: { ...prefs, [key]: !prefs[key] } })); }
    }

    async function askPopups() {
        if (typeof Notification === 'undefined') return;
        const p = await Notification.requestPermission();
        setPopups(p);
        if (p === 'granted') new Notification('VelBiz alerts are on', { body: 'Field visits will pop up here while this tab is in the background.' });
    }

    if (error) return <p className="vfa-muted" role="alert">{error}</p>;
    if (!state) return <p className="vfa-muted">Loading…</p>;

    return (
        <div className="vfa">
            <p className="vfa-intro">
                Every visit your reps complete, a planned visit skipped, a day started or ended, and an invoice from the field waiting
                for your approval shows on the bell at the top of the dashboard. You can also have them sent to Telegram and popped up by
                the browser.
            </p>

            <section className="vfa-block" aria-labelledby="vfa-tg">
                <h3 id="vfa-tg" className="vfa-title">Telegram</h3>
                {!state.botConfigured ? (
                    <p className="vfa-muted">Telegram is not set up on this server.</p>
                ) : state.linked ? (
                    <>
                        <p className="vfa-ok">Connected{state.linkedAs ? ` to ${state.linkedAs}` : ''}. Alerts arrive in that chat.</p>
                        <div className="vfa-row">
                            <button type="button" className="vfa-btn" onClick={test} disabled={busy === 'test'}>{busy === 'test' ? 'Sending…' : 'Send a test'}</button>
                            <button type="button" className="vfa-btn vfa-btn--danger" onClick={disconnect} disabled={busy === 'unlink'}>Disconnect</button>
                        </div>
                    </>
                ) : pending ? (
                    <div className="vfa-steps">
                        <ol>
                            <li>Telegram opened in a new tab. If it did not, <a href={pending.link} target="_blank" rel="noopener noreferrer">open this link</a>.</li>
                            <li>Press <strong>Start</strong> in the chat with the bot.</li>
                            <li>Come back and press Verify. The link works for {pending.expiresInMin} minutes.</li>
                        </ol>
                        <div className="vfa-row">
                            <button type="button" className="vfa-btn vfa-btn--primary" onClick={verify} disabled={busy === 'verify'}>{busy === 'verify' ? 'Checking…' : 'Verify'}</button>
                            <button type="button" className="vfa-btn" onClick={() => setPending(null)}>Cancel</button>
                        </div>
                    </div>
                ) : (
                    <div className="vfa-row">
                        <button type="button" className="vfa-btn vfa-btn--primary" onClick={connect} disabled={busy === 'link'}>{busy === 'link' ? 'Opening…' : 'Connect Telegram'}</button>
                    </div>
                )}

                {state.botConfigured && (
                    <fieldset className="vfa-kinds">
                        <legend>Send to Telegram when</legend>
                        {state.kinds.map(k => (
                            <label key={k.key} className="vfa-check">
                                <input type="checkbox" checked={!!state.prefs[k.key]} onChange={() => toggle(k.key)} />
                                <span>{k.label}</span>
                            </label>
                        ))}
                    </fieldset>
                )}
            </section>

            <section className="vfa-block" aria-labelledby="vfa-pop">
                <h3 id="vfa-pop" className="vfa-title">Browser popups</h3>
                {popups === 'unsupported' && <p className="vfa-muted">This browser does not show notifications.</p>}
                {popups === 'granted' && <p className="vfa-ok">On for this browser. They appear while the dashboard is open in a background tab.</p>}
                {popups === 'denied' && <p className="vfa-muted">Blocked for this site. Allow notifications in the browser&apos;s site settings to turn them on.</p>}
                {popups === 'default' && (
                    <div className="vfa-row">
                        <button type="button" className="vfa-btn" onClick={askPopups}>Turn on browser popups</button>
                    </div>
                )}
            </section>
        </div>
    );
}
