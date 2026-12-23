'use client';
/**
 * The field app's fetch: JSON in and out, never throws. A 401 means the
 * session ended (the login was used on another phone, or switched off), so it
 * goes back to the sign-in page with a full load, saying which when it knows.
 *
 * A server that could not reach its database to check the session (503,
 * 'unavailable', from getFieldUser) has done nothing with the request, so it
 * counts as no signal: the kept plan stays on screen and a tap is kept and
 * sent again, instead of the rep being signed out.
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
        if (res.status === 401) window.location.replace(data?.code === 'signed_in_elsewhere' ? '/cloud/login?ended=elsewhere' : '/cloud/login');
        return { ok: res.ok, status: res.status, data, offline: res.status === 503 && data?.code === 'unavailable' };
    } catch {
        return { ok: false, status: 0, data: { error: 'No signal. Check your connection and try again.' }, offline: true };
    }
}
