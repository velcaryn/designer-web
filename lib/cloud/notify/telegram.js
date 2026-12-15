/**
 * Telegram for VelBiz Cloud alerts: the VelBiz bot (TELEGRAM_BOT_TOKEN, the
 * same bot the site's forms use) writing to a chat an admin has linked.
 *
 * The site's own TELEGRAM_CHAT_ID is not used here. Each admin links their
 * own chat once (Config, Alerts): the app makes a one-time code, the admin
 * opens t.me/<bot>?start=<code> and presses Start, and verifyLinks() finds that
 * "/start <code>" message and stores the chat id on the admin's account.
 *
 * Third-party, so it FAILS OPEN: a send that errors or times out is logged and
 * forgotten, and never fails the check-out or the request that caused it.
 */

const API = 'https://api.telegram.org';
const TIMEOUT_MS = 4000;

export function telegramBotConfigured() {
    return Boolean(process.env.TELEGRAM_BOT_TOKEN);
}

async function call(method, payload) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return { ok: false, error: 'not_configured' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const res = await fetch(`${API}/bot${token}/${method}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload || {}),
            signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) return { ok: false, error: data.description || `http_${res.status}` };
        return { ok: true, result: data.result };
    } catch (err) {
        return { ok: false, error: err?.name === 'AbortError' ? 'timeout' : 'network' };
    } finally {
        clearTimeout(timer);
    }
}

let botUsernameCache = null;
/** The bot's @username, for the t.me link. Cached for the life of the instance. */
export async function botUsername() {
    if (botUsernameCache) return botUsernameCache;
    const r = await call('getMe');
    if (r.ok && r.result?.username) botUsernameCache = r.result.username;
    return botUsernameCache;
}

/** Sends plain text to one chat. Never throws; returns { ok, error? }. */
export async function sendTelegramTo(chatId, text) {
    if (!chatId) return { ok: false, error: 'no_chat' };
    const r = await call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true });
    if (!r.ok) console.error('[telegram] send failed (failing open):', r.error);
    return r;
}

/**
 * Reads the bot's pending updates and returns every "/start <code>" found, as
 * [{ code, chatId, username, firstName }], then confirms the updates so they
 * are not read again. Every code is returned, not just the caller's, so the
 * caller binds all pending links in one pass and none is lost to another
 * admin's verify having confirmed it first.
 */
export async function readStartCodes() {
    const r = await call('getUpdates', { timeout: 0, allowed_updates: ['message'] });
    if (!r.ok) return { ok: false, error: r.error, codes: [] };
    const updates = Array.isArray(r.result) ? r.result : [];
    const codes = [];
    let maxId = null;
    for (const u of updates) {
        if (typeof u.update_id === 'number') maxId = maxId === null ? u.update_id : Math.max(maxId, u.update_id);
        const m = u.message;
        const text = typeof m?.text === 'string' ? m.text.trim() : '';
        const match = /^\/start\s+([A-Z0-9]{6,16})$/.exec(text);
        if (match && m.chat?.id) {
            codes.push({ code: match[1], chatId: m.chat.id, username: m.from?.username || '', firstName: m.from?.first_name || '' });
        }
    }
    if (maxId !== null) await call('getUpdates', { offset: maxId + 1, timeout: 0 });
    return { ok: true, codes };
}
