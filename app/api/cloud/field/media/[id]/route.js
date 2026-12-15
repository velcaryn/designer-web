import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { MEDIA } from '@/lib/cloud/field/server';
import { mediaResponse } from '@/lib/cloud/field/media';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/field/media/[id] - a photo the rep took himself. */
export async function GET(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const media = await ctx.db.collection(MEDIA).findOne({ _id: new ObjectId(id), tenantId: ctx.user.tenantId, employeeId: ctx.employeeId });
        if (!media) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        return mediaResponse(media);
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/media/[id]') }, { status: 500 });
    }
}
