import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/field/notifications - notices addressed to this rep (approvals, sent-back invoices, plan changes). */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db } = ctx;
        const me = String(user.sub);
        const rows = await db.collection('erp_notifications').find({ tenantId: user.tenantId, 'audience.userId': me }).sort({ createdAt: -1 }).limit(30).toArray();
        return NextResponse.json({
            notifications: rows.map(n => ({ _id: String(n._id), kind: n.kind, title: n.title, body: n.body, link: n.link, createdAt: n.createdAt, read: (n.readBy || []).includes(me) })),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/notifications') }, { status: 500 });
    }
}

/** POST /api/cloud/field/notifications { all: true } - mark this rep's notices read. */
export async function POST(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db } = ctx;
        const me = String(user.sub);
        await db.collection('erp_notifications').updateMany({ tenantId: user.tenantId, 'audience.userId': me, readBy: { $ne: me } }, { $addToSet: { readBy: me } });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/notifications') }, { status: 500 });
    }
}
