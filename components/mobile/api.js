'use client';
/**
 * VelBiz Mobile's fetch: JSON in and out, never throws. Reading only: the
 * one write it makes is signing in and out (MobileShell), and
 * scripts/check-field.mjs holds the app to that.
 *
 * A 401 means the session ended. The app has its own sign-in screen, so an
 * installed app never leaves its home-screen window to sign in again: the
 * shell hears 'vbm:signed-out' and shows it.
 */
export const SIGNED_OUT_EVENT = 'vbm:signed-out';

export async function get(path) {
    try {
        const res = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
        return { ok: res.ok, status: res.status, data, offline: false };
    } catch {
        return { ok: false, status: 0, data: { error: 'No signal. Check your connection.' }, offline: true };
    }
}
