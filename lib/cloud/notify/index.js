/**
 * Workspace notifications: the dashboard bell, the field app's notices and
 * Telegram, written in one place.
 *
 * A notification is addressed either to the workspace's admins (everyone who
 * may manage Field Sales: owner, admin, or a custom user with the Field Sales
 * module) or to one user (a rep). It is stored first, so the bell always has
 * it, then sent to Telegram for each admin who linked a chat and left that
 * kind of alert on.
 *
 * Telegram fails open and is bounded: notify() waits at most a few seconds
 * for it and never throws, so a slow Telegram cannot fail a check-out.
 * With { background: true } it does not wait at all: the notification is
 * stored before the response, so the bell always has it, and the Telegram
 * send runs after the response has gone (next/server after()). The phone's
 * taps use this, because the rep should never wait on Telegram.
 */
import { after } from 'next/server';
import { NOT_DELETED } from '@/lib/userLifecycle';
import { sendTelegramTo } from './telegram';

/** Alert kinds an admin can switch on or off for Telegram, in display order. */
export const ADMIN_ALERT_KINDS = [
    { key: 'visit_checked_in', label: 'A rep checks in at a place' },
    { key: 'visit_completed', label: 'A visit is completed (check-out)' },
    { key: 'visit_skipped', label: 'A planned visit is skipped' },
    { key: 'day_started', label: 'A rep starts the day' },
    { key: 'day_ended', label: 'A rep ends the day' },
    { key: 'invoice_pending', label: 'An invoice from the field waits for approval' },
    { key: 'quote_sent', label: 'A rep sends a quote' },
    { key: 'field_new_device', label: 'A rep signs in on another phone' },
];
export const ADMIN_ALERT_KEYS = ADMIN_ALERT_KINDS.map(k => k.key);

/** Rep-facing kinds (shown in the field app only). */
export const REP_ALERT_KEYS = ['invoice_approved', 'invoice_sent_back', 'plan_changed'];

/** Telegram preferences with every admin kind present: on unless switched off. */
export function sanitizeAlertPrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const k of ADMIN_ALERT_KEYS) out[k] = src[k] !== false;
    return out;
}

/** Whether a user receives admin-audience notifications. */
export function receivesAdminAlerts(u) {
    const role = u?.role || 'owner';
    if (role === 'owner' || role === 'admin') return true;
    return role === 'custom' && u?.permissions?.field === true;
}

/** The Mongo filter for notifications a signed-in user may see. */
export function notificationScope(user) {
    const mine = { 'audience.userId': String(user.sub) };
    return receivesAdminAlerts(user)
        ? { tenantId: user.tenantId, $or: [{ audience: 'admins' }, mine] }
        : { tenantId: user.tenantId, ...mine };
}

const TELEGRAM_WAIT_MS = 3500;

/** Send a stored admin notification to every admin who linked Telegram and left its kind on. Never throws. */
async function sendToTelegram(db, tenantId, doc) {
    try {
        const admins = await db.collection('tenant_users').find(
            { tenantId, active: true, 'telegram.chatId': { $exists: true, $ne: null }, ...NOT_DELETED },
            { projection: { role: 1, permissions: 1, telegram: 1 } },
        ).toArray();
        const targets = admins.filter(a => receivesAdminAlerts(a) && sanitizeAlertPrefs(a.telegram?.prefs)[doc.kind]);
        if (!targets.length) return;
        const text = doc.body ? `${doc.title}\n${doc.body}` : doc.title;
        const sends = Promise.allSettled(targets.map(a => sendTelegramTo(a.telegram.chatId, text)));
        // Bounded wait; Telegram fails open (see the header).
        await Promise.race([sends, new Promise(r => setTimeout(r, TELEGRAM_WAIT_MS))]);
    } catch (err) {
        console.error('[notify] telegram fan-out failed (failing open)', err);
    }
}

/**
 * Store a notification and fan it out to Telegram.
 * n: { tenantId, audience: 'admins' | { userId }, kind, title, body, link?, refs?, actor? }
 */
export async function notify(db, n, opts = {}) {
    const doc = {
        tenantId: n.tenantId,
        audience: n.audience === 'admins' ? 'admins' : { userId: String(n.audience?.userId || '') },
        kind: String(n.kind || 'info'),
        title: String(n.title || '').slice(0, 200),
        body: String(n.body || '').slice(0, 1000),
        link: String(n.link || '').slice(0, 300),
        refs: n.refs && typeof n.refs === 'object' ? n.refs : {},
        actor: n.actor || null,
        readBy: [],
        createdAt: new Date(),
    };
    try {
        await db.collection('erp_notifications').insertOne(doc);
    } catch (err) {
        console.error('[notify] could not store notification', err);
    }

    if (doc.audience !== 'admins' || !ADMIN_ALERT_KEYS.includes(doc.kind)) return doc;

    const fanOut = () => sendToTelegram(db, n.tenantId, doc);
    if (opts.background) {
        try {
            after(fanOut);
            return doc;
        } catch {
            // Outside a request (a script), after() is not available: send now.
        }
    }
    await fanOut();
    return doc;
}
