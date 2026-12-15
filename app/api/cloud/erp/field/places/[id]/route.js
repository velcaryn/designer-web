import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { sanitizePlaceType } from '@/lib/cloud/field/constants';

export const dynamic = 'force-dynamic';

/**
 * PUT /api/cloud/erp/field/places/[id] { placeType?, area?, clearPin? }
 * Type and area for planning, and clearing a wrong pin so the next good
 * check-in sets it again.
 */
export async function PUT(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const body = await req.json().catch(() => ({}));
        const db = await getCloudDb();
        const set = { updatedAt: new Date() };
        if (body.placeType !== undefined) set.placeType = sanitizePlaceType(body.placeType);
        if (body.area !== undefined) set.area = String(body.area || '').trim().slice(0, 100);
        const update = { $set: set };
        if (body.clearPin === true) update.$unset = { geo: '' };
        const r = await db.collection('tenant_clients').updateOne({ _id: new ObjectId(id), tenantId: user.tenantId }, update);
        if (!r.matchedCount) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/erp/field/places/[id]') }, { status: 500 });
    }
}
