import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { listConnectKeys, createConnectKey, revokeConnectKey } from '@/lib/cloud/integrations/connectKeys';
import { logAudit } from '@/lib/auditLog';

/**
 * This company's integration keys for Velcaryn Connect. Config, and posting
 * into the books is accounting's, so both are needed.
 *
 * GET: the keys, newest first: label, last four characters, made, last used,
 * revoked. Never a key.
 * POST { label }: makes a key and returns it once.
 * DELETE ?id=: revokes a key; it stops working on its next use.
 */
export const dynamic = 'force-dynamic';

async function caller(req) {
    const user = await getCloudUser(req);
    if (!user) return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
    const denied = permissionDenied(user, 'config') || permissionDenied(user, 'accounting');
    if (denied) return { response: denied };
    return { user, db: await getCloudDb() };
}

export async function GET(req) {
    try {
        const c = await caller(req);
        if (c.response) return c.response;
        return NextResponse.json({ keys: await listConnectKeys(c.db, c.user.tenantId) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/config/integrations') }, { status: 500 });
    }
}

export async function POST(req) {
    try {
        const c = await caller(req);
        if (c.response) return c.response;
        const body = await req.json().catch(() => ({}));
        const made = await createConnectKey(c.db, c.user.tenantId, { label: body?.label, user: c.user });
        await logAudit(c.db, { tenantId: c.user.tenantId, actorType: 'tenant_user', actorId: String(c.user.sub || c.user.username || ''), action: 'integration_key.create', details: { keyId: made.record._id, last4: made.record.last4 } });
        return NextResponse.json(made, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    } catch (err) {
        if (err?.publicMessage) return NextResponse.json({ error: err.publicMessage }, { status: err.status || 400 });
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/config/integrations') }, { status: 500 });
    }
}

export async function DELETE(req) {
    try {
        const c = await caller(req);
        if (c.response) return c.response;
        const id = new URL(req.url).searchParams.get('id');
        const ok = await revokeConnectKey(c.db, c.user.tenantId, id, c.user);
        if (!ok) return NextResponse.json({ error: 'That key was not found, or is revoked already.' }, { status: 404 });
        await logAudit(c.db, { tenantId: c.user.tenantId, actorType: 'tenant_user', actorId: String(c.user.sub || c.user.username || ''), action: 'integration_key.revoke', details: { keyId: String(id) } });
        return NextResponse.json({ ok: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/erp/config/integrations') }, { status: 500 });
    }
}
