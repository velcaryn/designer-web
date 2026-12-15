import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { notificationScope } from '@/lib/cloud/notify';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/notifications - the bell: the latest notifications this user
 * may see (admins: the workspace's field alerts; anyone: those addressed to
 * them) and how many are unread. No module gate beyond that scope: a user who
 * manages nothing sees only notices addressed to them.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const db = await getCloudDb();
        const me = String(user.sub);
        const scope = notificationScope(user);
        const [rows, unread] = await Promise.all([
            db.collection('erp_notifications').find(scope).sort({ createdAt: -1 }).limit(40).toArray(),
            db.collection('erp_notifications').countDocuments({ ...scope, readBy: { $ne: me } }),
        ]);
        return NextResponse.json({
            unread,
            notifications: rows.map(n => ({
                _id: String(n._id), kind: n.kind, title: n.title, body: n.body, link: n.link,
                createdAt: n.createdAt, read: (n.readBy || []).includes(me),
            })),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/notifications') }, { status: 500 });
    }
}

/** POST /api/cloud/notifications { ids?: [], all?: true } - mark read. */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const db = await getCloudDb();
        const me = String(user.sub);
        const body = await req.json().catch(() => ({}));
        const filter = { ...notificationScope(user), readBy: { $ne: me } };
        if (!body.all) {
            const ids = (Array.isArray(body.ids) ? body.ids : []).filter(id => ObjectId.isValid(id)).slice(0, 100).map(id => new ObjectId(id));
            if (!ids.length) return NextResponse.json({ success: true });
            filter._id = { $in: ids };
        }
        await db.collection('erp_notifications').updateMany(filter, { $addToSet: { readBy: me } });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/notifications') }, { status: 500 });
    }
}
