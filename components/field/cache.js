'use client';
/**
 * What the field app keeps on the phone so it opens at once: who the rep is
 * and today's plan. The screens draw from here first and ask the server in
 * the background; a newer answer replaces the copy as soon as it comes.
 *
 * Keyed by the signed-in user, and a day's plan by its date, so a copy is
 * never shown for another login or another day. Sign-out clears it all.
 * Storage that fails (private mode, full) only means the app waits for the
 * server, as it did before.
 */
const ME_KEY = 'vbf_cache_me_v1';
const DAY_PREFIX = 'vbf_cache_day_v1:';

function readJSON(key) {
    try { return JSON.parse(window.localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeJSON(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or blocked: the app just waits for the server */ }
}

/** The IST date on the phone, the same key the server uses for a day. */
export function phoneDayKey() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function cachedMe() {
    if (typeof window === 'undefined') return null;
    const v = readJSON(ME_KEY);
    return v?.me?.user?.id ? v.me : null;
}
export function saveMe(me) {
    if (me?.user?.id) writeJSON(ME_KEY, { me, savedAt: Date.now() });
}

const dayKey = (userId, date) => `${DAY_PREFIX}${userId}:${date}`;

/** Today's plan as the phone last had it, or null. */
export function cachedDay(userId, date = phoneDayKey()) {
    if (typeof window === 'undefined' || !userId) return null;
    const v = readJSON(dayKey(userId, date));
    return v?.data?.date === date ? v.data : null;
}

/** Keep the plan the server just sent, and drop copies of other days. */
export function saveDay(userId, data) {
    if (!userId || !data?.date) return;
    writeJSON(dayKey(userId, data.date), { data, savedAt: Date.now() });
    try {
        for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
            const k = window.localStorage.key(i);
            if (k?.startsWith(DAY_PREFIX) && k !== dayKey(userId, data.date)) window.localStorage.removeItem(k);
        }
    } catch { /* nothing to tidy */ }
}

/** Put one changed visit into the kept plan, so the list is right before the next refresh. */
export function saveVisit(userId, visit) {
    if (!userId || !visit?._id || !visit.date) return;
    const data = cachedDay(userId, visit.date);
    if (!data) return;
    const visits = (data.visits || []).map(v => (v._id === visit._id ? { ...v, ...visit } : v));
    saveDay(userId, { ...data, visits });
}

/** One visit from the kept plan, for a visit screen that opens before the server answers. */
export function cachedVisit(userId, visitId) {
    const data = cachedDay(userId);
    return data?.visits?.find(v => v._id === visitId) || null;
}

export function clearCache() {
    try {
        window.localStorage.removeItem(ME_KEY);
        for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
            const k = window.localStorage.key(i);
            if (k?.startsWith(DAY_PREFIX)) window.localStorage.removeItem(k);
        }
    } catch { /* nothing kept */ }
}
