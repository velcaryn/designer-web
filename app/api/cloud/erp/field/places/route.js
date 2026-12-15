import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { sanitizeNewPlace, sanitizePlaceType } from '@/lib/cloud/field/constants';
import { lastVisitByClient } from '@/lib/cloud/field/admin';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/erp/field/places - customers to plan visits to, with type, area, pin and last visit. */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const db = await getCloudDb();
        const [rows, last] = await Promise.all([
            db.collection('tenant_clients').find(
                { tenantId: user.tenantId, $or: [{ roles: 'customer' }, { roles: { $exists: false } }, { roles: { $size: 0 } }] },
                { projection: { name: 1, placeType: 1, area: 1, address: 1, phone: 1, contactPerson: 1, geo: 1 } },
            ).sort({ name: 1 }).limit(1000).toArray(),
            lastVisitByClient(db, user.tenantId),
        ]);
        return NextResponse.json({
            places: rows.map(c => ({
                _id: String(c._id), name: c.name, placeType: sanitizePlaceType(c.placeType), area: c.area || '', address: c.address || '',
                phone: c.phone || '', contactPerson: c.contactPerson || '', pinned: !!c.geo, pin: c.geo ? { lat: c.geo.lat, lng: c.geo.lng, source: c.geo.source || '' } : null,
                lastVisit: last.get(String(c._id))?.last || null, visits: last.get(String(c._id))?.count || 0,
            })),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/places') }, { status: 500 });
    }
}

/** POST /api/cloud/erp/field/places { name, placeType, area, address, phone, contactPerson } - a new hospital or clinic, saved as a customer. */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const p = sanitizeNewPlace(await req.json().catch(() => ({})));
        if (!p.name) return NextResponse.json({ error: 'Give the place a name.' }, { status: 400 });
        const db = await getCloudDb();
        const doc = {
            tenantId: user.tenantId, name: p.name, contactPerson: p.contactPerson, phone: p.phone, email: '', address: p.address, gstin: '',
            drugLicenceNo: '', registrationNo: '', roles: ['customer'], company: '', panNumber: '', paymentTerms: '', notes: '',
            placeType: p.placeType, area: p.area, createdAt: new Date(), updatedAt: new Date(),
        };
        const r = await db.collection('tenant_clients').insertOne(doc);
        return NextResponse.json({ success: true, place: { _id: String(r.insertedId), name: doc.name, placeType: doc.placeType, area: doc.area, address: doc.address, phone: doc.phone, pinned: false, lastVisit: null, visits: 0 } }, { status: 201 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/field/places') }, { status: 500 });
    }
}
