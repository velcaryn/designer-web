import { NextResponse } from 'next/server';
import { ObjectId, Binary } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey } from '@/lib/cloud/field/geo';
import { MAX_PHOTOS_PER_VISIT } from '@/lib/cloud/field/constants';
import { decodeImageDataUrl } from '@/lib/cloud/field/media';
import { VISITS, MEDIA } from '@/lib/cloud/field/server';
import { rateLimitBy } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const PHOTO_LIMIT = { max: 60, windowMs: 60 * 60 * 1000 };

/**
 * POST /api/cloud/field/visits/[id]/photos { dataUrl }
 * A visiting card (or any photo from the visit), while checked in or later
 * the same day. At most four per visit.
 */
export async function POST(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const limited = await rateLimitBy(`${user.tenantId}:${employeeId}`, 'field-photo', PHOTO_LIMIT);
        if (limited) return limited;

        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
        const open = visit.status === 'in_progress' || (visit.status === 'completed' && visit.date === istDayKey());
        if (!open) return NextResponse.json({ error: 'Photos can be added while checked in, or later the same day.' }, { status: 409 });
        if ((visit.photos || []).length >= MAX_PHOTOS_PER_VISIT) return NextResponse.json({ error: `A visit holds at most ${MAX_PHOTOS_PER_VISIT} photos.` }, { status: 400 });

        const body = await req.json().catch(() => ({}));
        const decoded = decodeImageDataUrl(body.dataUrl);
        if (decoded.error) return NextResponse.json({ error: decoded.error }, { status: 400 });

        const media = {
            tenantId: user.tenantId, employeeId, visitId: String(visit._id), kind: 'visiting_card',
            mime: decoded.mime, size: decoded.bytes.length, data: new Binary(decoded.bytes), createdAt: new Date(),
        };
        const r = await db.collection(MEDIA).insertOne(media);
        const photoId = String(r.insertedId);
        await db.collection(VISITS).updateOne({ _id: visit._id }, { $push: { photos: photoId }, $set: { updatedAt: new Date() } });
        return NextResponse.json({ success: true, photoId }, { status: 201 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits/[id]/photos') }, { status: 500 });
    }
}

/** DELETE /api/cloud/field/visits/[id]/photos?photoId= - remove a photo taken by mistake, same day only. */
export async function DELETE(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
        if (visit.date !== istDayKey()) return NextResponse.json({ error: 'Only today\'s photos can be removed.' }, { status: 409 });
        const photoId = new URL(req.url).searchParams.get('photoId');
        if (!photoId || !ObjectId.isValid(photoId) || !(visit.photos || []).map(String).includes(photoId)) {
            return NextResponse.json({ error: 'Photo not found.' }, { status: 404 });
        }
        await db.collection(MEDIA).deleteOne({ _id: new ObjectId(photoId), tenantId: user.tenantId, employeeId });
        await db.collection(VISITS).updateOne({ _id: visit._id }, { $pull: { photos: photoId }, $set: { updatedAt: new Date() } });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/field/visits/[id]/photos') }, { status: 500 });
    }
}
