'use client';
/**
 * A small retry queue for the taps that must not be lost: Start day, Check
 * in, Check out and End day. Inside a hospital the signal often drops; the
 * tap is stored on the phone with the time it was made (deviceAt) and sent
 * when the signal is back. The server takes the stored time, bounded, so the
 * visit keeps the time the rep actually tapped.
 *
 * Only a network failure queues a tap. A refusal from the server (a reason
 * needed, a visit already done) is shown at once instead.
 */
import { api } from './api';

const KEY = 'vbf_queue_v1';
const listeners = new Set();

const EMPTY = [];
let cachedRaw = null;
let cachedList = EMPTY;

function rawList() {
    try { return window.localStorage.getItem(KEY) || '[]'; } catch { return '[]'; }
}
function parse(raw) {
    try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? v : EMPTY;
    } catch { return EMPTY; }
}
function read() {
    return parse(rawList());
}
function write(list) {
    window.localStorage.setItem(KEY, JSON.stringify(list));
    for (const fn of listeners) fn();
}

/*
 * For useSyncExternalStore. The snapshot must be the same array until the
 * stored list changes, or React sees a new value on every render and loops,
 * so it is cached on the stored string.
 */
export function subscribeQueue(fn) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}
export function queueSnapshot() {
    if (typeof window === 'undefined') return EMPTY;
    const raw = rawList();
    if (raw !== cachedRaw) {
        cachedRaw = raw;
        cachedList = parse(raw);
    }
    return cachedList;
}
export function queueServerSnapshot() {
    return EMPTY;
}

/**
 * Send a tap now; if there is no signal, keep it for later.
 * Returns the api() result, with queued: true when it was kept.
 */
export async function sendOrQueue({ path, body, label, visitId = null }) {
    const payload = { ...body, deviceAt: body?.deviceAt || new Date().toISOString() };
    const r = await api(path, { method: 'POST', body: payload });
    if (!r.offline) return r;
    const list = read().filter(x => !(x.path === path)); // one pending tap per action
    list.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, path, body: payload, label, visitId, at: payload.deviceAt });
    write(list);
    return { ...r, queued: true };
}

/**
 * Keep a tap without trying to send it now: for a step that must reach the
 * server after one already waiting, such as a check-in's location after a
 * check-in kept for want of signal. The queue sends in order.
 */
export function enqueue({ path, body, label, visitId = null }) {
    const payload = { ...body, deviceAt: body?.deviceAt || new Date().toISOString() };
    const list = read().filter(x => !(x.path === path));
    list.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, path, body: payload, label, visitId, at: payload.deviceAt });
    write(list);
    return { ok: false, status: 0, data: {}, offline: true, queued: true };
}

/** Whether a tap for this path is waiting on the phone. */
export function isQueued(path) {
    return read().some(x => x.path === path);
}

let flushing = false;
/** Try every kept tap, oldest first. Returns [{ item, result }] for those that got an answer. */
export async function flushQueue() {
    if (flushing || typeof window === 'undefined') return [];
    flushing = true;
    const done = [];
    try {
        for (const item of read()) {
            const r = await api(item.path, { method: 'POST', body: item.body });
            if (r.offline) break; // still no signal: keep this and the rest
            write(read().filter(x => x.id !== item.id));
            done.push({ item, result: r });
        }
    } finally {
        flushing = false;
    }
    return done;
}
