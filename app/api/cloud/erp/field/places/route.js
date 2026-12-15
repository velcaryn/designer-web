import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { sanitizeNewPlace, sanitizePlaceType, placeLocationFields } from '@/lib/cloud/field/constants';
import { lastVisitByClient } from '@/lib/cloud/field/admin';
import { findSamePlace } from '@/lib/cloud/field/server';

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

/**
 * POST /api/cloud/erp/field/places { name, placeType, area, address, phone, contactPerson, geo?, mapsUrl? }
 * A new hospital or clinic, saved as a customer. One that is a customer
 * already (findSamePlace) answers 409 with code 'same_place' and the existing
 * place, which the planner then adds to the plan instead.
 */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const p = sanitizeNewPlace(await req.json().catch(() => ({})));
        if (!p.name) return NextResponse.json({ error: 'Give the place a name.' }, { status: 400 });
        const db = await getCloudDb();
        // Typed in again: the planner adds the customer it already is instead.
        const same = await findSamePlace(db, user.tenantId, p);
        if (same) {
            return NextResponse.json({
                error: `${same.name}${same.area ? ` (${same.area})` : ''} is already a customer. Find it in the list, or give this one its own area.`,
                code: 'same_place', existing: { _id: String(same._id), name: same.name, area: same.area || '' },
            }, { status: 409 });
        }
        const doc = {
            tenantId: user.tenantId, name: p.name, contactPerson: p.contactPerson, phone: p.phone, email: '', address: p.address, gstin: '',
            drugLicenceNo: '', registrationNo: '', roles: ['customer'], company: '', panNumber: '', paymentTerms: '', notes: '',
            placeType: p.placeType, area: p.area, ...placeLocationFields(p), createdAt: new Date(), updatedAt: new Date(),
        };
        const r = await db.collection('tenant_clients').insertOne(doc);
        return NextResponse.json({ success: true, place: { _id: String(r.insertedId), name: doc.name, placeType: doc.placeType, area: doc.area, address: doc.address, phone: doc.phone, pinned: !!doc.geo, pin: doc.geo ? { lat: doc.geo.lat, lng: doc.geo.lng, source: doc.geo.source } : null, lastVisit: null, visits: 0 } }, { status: 201 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/field/places') }, { status: 500 });
    }
}
