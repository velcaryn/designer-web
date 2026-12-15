import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { MEDIA } from '@/lib/cloud/field/server';
import { mediaResponse } from '@/lib/cloud/field/media';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/erp/field/media/[id] - a visit photo, for whoever manages Field Sales. */
export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const db = await getCloudDb();
        const media = await db.collection(MEDIA).findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!media) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        return mediaResponse(media);
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/media/[id]') }, { status: 500 });
    }
}
