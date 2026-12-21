'use client';
/**
 * "Put VelBiz on your home screen", once, for a phone that has not.
 *
 * Android Chrome offers a real install (beforeinstallprompt): one tap. An
 * iPhone has no such event, so it gets the three Safari steps instead, drawn
 * the way Safari shows them. Nothing shows inside the installed app, on a
 * computer, or for a week after "Not now". The More tab always has the steps.
 */
import { useEffect, useState } from 'react';
import { Share, SquarePlus, X } from 'lucide-react';

const SNOOZE_KEY = 'vbm-install-snoozed';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

export function isStandalone() {
    if (typeof window === 'undefined') return false;
    return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

export function isIOS() {
    if (typeof navigator === 'undefined') return false;
    // iPadOS reports itself as a Mac; a touch screen gives it away.
    return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function snoozed() {
    try { return Date.now() - Number(window.localStorage.getItem(SNOOZE_KEY) || 0) < SNOOZE_MS; } catch { return false; }
}

export function IosSteps() {
    return (
        <ol className="vbm-steps">
            <li><span className="vbm-steps__n">1</span><span>Tap <strong>Share</strong> <Share size={17} aria-label="(the square with an arrow)" className="vbm-steps__icon" /> in Safari&apos;s bar.</span></li>
            <li><span className="vbm-steps__n">2</span><span>Scroll down and tap <strong>Add to Home Screen</strong> <SquarePlus size={17} aria-hidden="true" className="vbm-steps__icon" />.</span></li>
            <li><span className="vbm-steps__n">3</span><span>Tap <strong>Add</strong>. VelBiz opens from its own icon, full screen.</span></li>
        </ol>
    );
}

export default function InstallPrompt() {
    const [mode, setMode] = useState(null); // null | 'ios' | 'android'
    const [deferred, setDeferred] = useState(null);

    useEffect(() => {
        if (isStandalone() || snoozed()) return undefined;
        // Chrome can offer the install at any moment, including after "Not now":
        // keep the offer for the More tab, but do not bring the sheet back.
        const onPrompt = (e) => { e.preventDefault(); setDeferred(e); if (!snoozed()) setMode('android'); };
        window.addEventListener('beforeinstallprompt', onPrompt);
        // An iPhone never fires the event: show the steps after a moment, once the app has drawn.
        const t = isIOS() ? setTimeout(() => setMode('ios'), 1500) : null;
        return () => { window.removeEventListener('beforeinstallprompt', onPrompt); if (t) clearTimeout(t); };
    }, []);

    function later() {
        try { window.localStorage.setItem(SNOOZE_KEY, String(Date.now())); } catch { /* private mode: it shows again next time */ }
        setMode(null);
    }

    async function install() {
        if (!deferred) return;
        deferred.prompt();
        await deferred.userChoice.catch(() => null);
        setDeferred(null);
        setMode(null);
    }

    if (!mode) return null;
    return (
        <div className="vbf-sheet-wrap vbm-install-wrap" role="dialog" aria-modal="true" aria-labelledby="vbm-install-title">
            <div className="vbf-sheet vbm-install">
                <button type="button" className="vbf-icon-btn vbf-icon-btn--plain vbm-install__x" onClick={later} aria-label="Not now"><X size={20} aria-hidden="true" /></button>
                <div className="vbm-install__icon" aria-hidden="true">V</div>
                <h2 id="vbm-install-title" className="vbf-sheet__title">Put VelBiz on your home screen</h2>
                <p className="vbf-sheet__text">It opens like an app, full screen, straight to the field team live.</p>
                {mode === 'ios' ? <IosSteps /> : null}
                <div className="vbf-sheet__actions">
                    {mode === 'android' && <button type="button" className="vbf-btn vbf-btn--primary vbf-btn--lg vbf-btn--block" onClick={install}>Install app</button>}
                    <button type="button" className="vbf-btn vbf-btn--ghost vbf-btn--block" onClick={later}>{mode === 'ios' ? 'Done' : 'Not now'}</button>
                </div>
            </div>
        </div>
    );
}
