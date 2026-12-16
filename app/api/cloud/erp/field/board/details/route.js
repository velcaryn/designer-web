import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey, mapsLink } from '@/lib/cloud/field/geo';
import { VISITS } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/field/board/details?date= - the rest of every visit on
 * the board, in one answer: where each check-in and check-out was on the map,
 * the place's pin, the card photos and the quotes and invoices made there.
 *
 * The board draws its list first and asks for this straight after, so a
 * stop's details are already there when the office opens it.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const db = await getCloudDb();
        const asked = new URL(req.url).searchParams.get('date');
        const date = isDayKey(asked) ? asked : istDayKey();
        const tenantId = user.tenantId;
        const visits = await db.collection(VISITS).find(
            { tenantId, date },
            { projection: { checkIn: 1, checkOut: 1, place: 1, photos: 1, documents: 1, clientId: 1 } },
        ).toArray();

        const docIds = visits.flatMap(v => (v.documents || []).map(d => d.docId)).filter(x => ObjectId.isValid(String(x))).map(x => new ObjectId(String(x)));
        const clientIds = [...new Set(visits.map(v => v.clientId).filter(x => ObjectId.isValid(String(x))))].map(x => new ObjectId(String(x)));
        const [docs, clients] = await Promise.all([
            docIds.length ? db.collection('tenant_documents').find({ _id: { $in: docIds }, tenantId }, { projection: { docType: 1, docNumber: 1, status: 1, approval: 1, grandTotal: 1 } }).toArray() : [],
            clientIds.length ? db.collection('tenant_clients').find({ _id: { $in: clientIds }, tenantId }, { projection: { address: 1, phone: 1, contactPerson: 1, mapsUrl: 1 } }).toArray() : [],
        ]);
        const docById = new Map(docs.map(d => [String(d._id), d]));
        const clientById = new Map(clients.map(c => [String(c._id), c]));

        const details = {};
        for (const v of visits) {
            const c = clientById.get(String(v.clientId)) || null;
            details[String(v._id)] = {
                maps: { checkIn: mapsLink(v.checkIn?.fix), checkOut: mapsLink(v.checkOut?.fix), pin: mapsLink(v.place?.pin) },
                photos: (v.photos || []).map(p => `/api/cloud/erp/field/media/${p}`),
                place: { address: c?.address || v.place?.address || '', phone: c?.phone || v.place?.phone || '', contactPerson: c?.contactPerson || '', mapsUrl: c?.mapsUrl || '' },
                documents: (v.documents || []).map(x => docById.get(String(x.docId))).filter(Boolean).map(d => ({
                    _id: String(d._id), docType: d.docType, docNumber: d.docNumber || null, status: d.status, approval: d.approval?.status || null, grandTotal: d.grandTotal,
                })),
            };
        }
        return NextResponse.json({ date, details });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/board/details') }, { status: 500 });
    }
}
