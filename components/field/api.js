'use client';
/**
 * The field app's fetch: JSON in and out, never throws. A 401 means the
 * session ended (signed out elsewhere, or the login was switched off), so it
 * goes back to the sign-in page with a full load.
 */
export async function api(path, { method = 'GET', body } = {}) {
    try {
        const res = await fetch(path, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) window.location.replace('/cloud/login');
        return { ok: res.ok, status: res.status, data, offline: false };
    } catch {
        return { ok: false, status: 0, data: { error: 'No signal. Check your connection and try again.' }, offline: true };
    }
}
