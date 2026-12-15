import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { mapsLink } from '@/lib/cloud/field/geo';
import { VISITS, publicVisit } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/erp/field/visits/[id] - one visit in full: fixes with map links, people met, photos, documents. */
export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const db = await getCloudDb();
        const v = await db.collection(VISITS).findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!v) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const docIds = (v.documents || []).map(d => d.docId).filter(x => ObjectId.isValid(x)).map(x => new ObjectId(x));
        const docs = docIds.length
            ? await db.collection('tenant_documents').find({ _id: { $in: docIds }, tenantId: user.tenantId }, { projection: { docType: 1, docNumber: 1, status: 1, approval: 1, grandTotal: 1 } }).toArray()
            : [];
        return NextResponse.json({
            visit: publicVisit(v),
            maps: { checkIn: mapsLink(v.checkIn?.fix), checkOut: mapsLink(v.checkOut?.fix), pin: mapsLink(v.place?.pin) },
            photos: (v.photos || []).map(p => `/api/cloud/erp/field/media/${p}`),
            documents: docs.map(d => ({ _id: String(d._id), docType: d.docType, docNumber: d.docNumber || null, status: d.status, approval: d.approval?.status || null, grandTotal: d.grandTotal })),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/visits/[id]') }, { status: 500 });
    }
}
