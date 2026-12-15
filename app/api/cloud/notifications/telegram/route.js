import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { receivesAdminAlerts, sanitizeAlertPrefs, ADMIN_ALERT_KINDS } from '@/lib/cloud/notify';
import { telegramBotConfigured, botUsername, readStartCodes, sendTelegramTo } from '@/lib/cloud/notify/telegram';
import { rateLimitBy } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const LINK_TTL_MS = 15 * 60 * 1000;
const VERIFY_LIMIT = { max: 20, windowMs: 10 * 60 * 1000 };
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
    const bytes = crypto.randomBytes(10);
    return 'VB' + Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

async function gate(req) {
    const user = await getCloudUser(req);
    if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
    if (!receivesAdminAlerts(user)) return { error: NextResponse.json({ error: 'Only those who manage Field Sales get these alerts.' }, { status: 403 }) };
    const db = await getCloudDb();
    const account = await db.collection('tenant_users').findOne({ _id: new ObjectId(String(user.sub)), tenantId: user.tenantId }, { projection: { telegram: 1, telegramLink: 1, name: 1 } });
    if (!account) return { error: NextResponse.json({ error: 'Account not found.' }, { status: 404 }) };
    return { user, db, account };
}

function status(account) {
    return {
        botConfigured: telegramBotConfigured(),
        linked: !!account.telegram?.chatId,
        linkedAs: account.telegram?.username ? `@${account.telegram.username}` : (account.telegram?.firstName || ''),
        linkedAt: account.telegram?.linkedAt || null,
        prefs: sanitizeAlertPrefs(account.telegram?.prefs),
        kinds: ADMIN_ALERT_KINDS,
    };
}

/** GET - this admin's Telegram link and alert choices. */
export async function GET(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        return NextResponse.json(status(g.account));
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/notifications/telegram') }, { status: 500 });
    }
}

/**
 * POST { action: 'link' | 'verify' | 'test' }
 *   link:   a one-time code and the t.me link that carries it.
 *   verify: reads the bot's messages for "/start <code>" and binds the chat.
 *           Every pending code found is bound to its own account, so one
 *           admin's verify never loses another's link.
 *   test:   sends a test message to the linked chat.
 */
export async function POST(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        const { user, db, account } = g;
        if (!telegramBotConfigured()) return NextResponse.json({ error: 'Telegram is not set up on this server.' }, { status: 503 });
        const body = await req.json().catch(() => ({}));

        if (body.action === 'link') {
            const code = newCode();
            await db.collection('tenant_users').updateOne({ _id: account._id }, { $set: { telegramLink: { code, expiresAt: new Date(Date.now() + LINK_TTL_MS) } } });
            const bot = await botUsername();
            if (!bot) return NextResponse.json({ error: 'Telegram did not answer. Try again in a minute.' }, { status: 502 });
            return NextResponse.json({ code, bot, link: `https://t.me/${bot}?start=${code}`, expiresInMin: LINK_TTL_MS / 60000 });
        }

        if (body.action === 'verify') {
            const limited = await rateLimitBy(String(user.sub), 'telegram-verify', VERIFY_LIMIT);
            if (limited) return limited;
            const read = await readStartCodes();
            if (!read.ok) return NextResponse.json({ error: 'Telegram did not answer. Try again in a minute.' }, { status: 502 });
            const now = new Date();
            for (const c of read.codes) {
                const target = await db.collection('tenant_users').findOne({ 'telegramLink.code': c.code, 'telegramLink.expiresAt': { $gt: now } }, { projection: { _id: 1, tenantId: 1 } });
                if (!target) continue;
                await db.collection('tenant_users').updateOne({ _id: target._id }, {
                    $set: { 'telegram.chatId': c.chatId, 'telegram.username': c.username, 'telegram.firstName': c.firstName, 'telegram.linkedAt': now },
                    $unset: { telegramLink: '' },
                });
                const tenant = await db.collection('tenants').findOne({ tenantId: target.tenantId }, { projection: { businessName: 1 } });
                await sendTelegramTo(c.chatId, `Connected. VelBiz field alerts for ${tenant?.businessName || 'your workspace'} will arrive here.`);
            }
            const fresh = await db.collection('tenant_users').findOne({ _id: account._id }, { projection: { telegram: 1 } });
            if (!fresh?.telegram?.chatId) {
                return NextResponse.json({ ...status({ ...account, ...fresh }), error: 'Not found yet. Open the link, press Start in Telegram, then Verify again.' }, { status: 404 });
            }
            return NextResponse.json(status({ ...account, ...fresh }));
        }

        if (body.action === 'test') {
            if (!account.telegram?.chatId) return NextResponse.json({ error: 'Connect Telegram first.' }, { status: 400 });
            const r = await sendTelegramTo(account.telegram.chatId, `Test from VelBiz: field alerts reach this chat. (${user.businessName || ''})`);
            if (!r.ok) return NextResponse.json({ error: 'Telegram did not deliver it. If you blocked the bot, unblock it and try again.' }, { status: 502 });
            return NextResponse.json({ success: true });
        }
        return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/notifications/telegram') }, { status: 500 });
    }
}

/** PUT { prefs } - which alerts go to Telegram. */
export async function PUT(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        const body = await req.json().catch(() => ({}));
        const prefs = sanitizeAlertPrefs(body.prefs);
        await g.db.collection('tenant_users').updateOne({ _id: g.account._id }, { $set: { 'telegram.prefs': prefs } });
        return NextResponse.json(status({ ...g.account, telegram: { ...(g.account.telegram || {}), prefs } }));
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/notifications/telegram') }, { status: 500 });
    }
}

/** DELETE - disconnect Telegram for this admin. */
export async function DELETE(req) {
    try {
        const g = await gate(req);
        if (g.error) return g.error;
        await g.db.collection('tenant_users').updateOne({ _id: g.account._id }, { $unset: { 'telegram.chatId': '', 'telegram.username': '', 'telegram.firstName': '', 'telegram.linkedAt': '', telegramLink: '' } });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/notifications/telegram') }, { status: 500 });
    }
}
