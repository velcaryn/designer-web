'use client';
/**
 * Location for the field app, read only on a tap (Start day, Check in, Check
 * out, End day). Never watched in the background.
 *
 * The one exception is the Map screen's "You are here" (watchFix below): it
 * follows the phone's position while that screen is open, to draw the dot
 * and sort the stops by distance, and stops the moment the screen closes.
 * That position stays on the phone: it is never sent or saved.
 *
 * On localhost a simulated position can stand in for the GPS, so the whole
 * day can be walked through on a laptop (SimulateLocation.js sets it). The
 * simulation is ignored on any other host.
 */
const SIM_KEY = 'vbf_sim_location';

export function isLocalhost() {
    return typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
}

export function simulatedFix() {
    if (!isLocalhost()) return null;
    try {
        const v = JSON.parse(window.localStorage.getItem(SIM_KEY) || 'null');
        return v && Number.isFinite(v.lat) && Number.isFinite(v.lng) ? { lat: v.lat, lng: v.lng, accuracy: Number.isFinite(v.accuracy) ? v.accuracy : 15, label: v.label || '' } : null;
    } catch { return null; }
}

export function setSimulatedFix(v) {
    if (!isLocalhost()) return;
    if (v) window.localStorage.setItem(SIM_KEY, JSON.stringify(v));
    else window.localStorage.removeItem(SIM_KEY);
    window.dispatchEvent(new Event('vbf-sim-changed'));
}

/**
 * Resolves { fix: { lat, lng, accuracy } } or { error, message }.
 * error is one of: denied, unavailable, timeout, unsupported.
 *
 * Always a fresh position (maximumAge 0). The fix is the record of where the
 * rep was when he tapped; a cached one can be the last place's, and then a
 * check-in is flagged off-site, or pins a new place, at the wrong spot.
 */
export function getFix({ timeoutMs = 15000 } = {}) {
    const sim = simulatedFix();
    if (sim) return Promise.resolve({ fix: { lat: sim.lat, lng: sim.lng, accuracy: sim.accuracy }, simulated: true });
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
        return Promise.resolve({ error: 'unsupported', message: 'This phone cannot share its location here.' });
    }
    return new Promise(resolve => {
        navigator.geolocation.getCurrentPosition(
            pos => resolve({ fix: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) } }),
            err => {
                if (err.code === 1) resolve({ error: 'denied', message: 'Location is blocked for this app. Allow it in the browser’s site settings, then try again.' });
                else if (err.code === 3) resolve({ error: 'timeout', message: 'The GPS took too long. Step outside or near a window and try again.' });
                else resolve({ error: 'unavailable', message: 'The GPS could not find you. Turn on Location and try again.' });
            },
            { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs },
        );
    });
}

export function describeAccuracy(acc) {
    if (!Number.isFinite(acc)) return '';
    if (acc <= 30) return `accurate to ${acc} m`;
    if (acc <= 100) return `within about ${acc} m`;
    return `rough, within ${acc >= 1000 ? `${(acc / 1000).toFixed(1)} km` : `${acc} m`}`;
}

/**
 * Follows the position for the Map screen while it is open. onFix gets
 * { lat, lng, accuracy, simulated }, onError gets { error, message } as in
 * getFix(). Returns a function that stops it. On localhost a simulated
 * position wins, and follows the simulation picker.
 */
export function watchFix(onFix, onError) {
    if (simulatedFix()) {
        const send = () => { const s = simulatedFix(); if (s) onFix({ lat: s.lat, lng: s.lng, accuracy: s.accuracy, simulated: true }); };
        send();
        window.addEventListener('vbf-sim-changed', send);
        return () => window.removeEventListener('vbf-sim-changed', send);
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
        onError?.({ error: 'unsupported', message: 'This phone cannot share its location here.' });
        return () => {};
    }
    const id = navigator.geolocation.watchPosition(
        pos => onFix({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) }),
        err => {
            if (err.code === 1) onError?.({ error: 'denied', message: 'Location is blocked for this app. Allow it in the browser’s site settings to see where you are.' });
            else if (err.code === 3) onError?.({ error: 'timeout', message: 'The GPS is taking long. Step outside or near a window.' });
            else onError?.({ error: 'unavailable', message: 'The GPS could not find you. Turn on Location on the phone.' });
        },
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
}

/** 'granted' | 'prompt' | 'denied' | 'unknown', without asking. */
export async function locationPermission() {
    if (simulatedFix()) return 'granted';
    try {
        const r = await navigator.permissions?.query({ name: 'geolocation' });
        return r?.state || 'unknown';
    } catch { return 'unknown'; }
}
