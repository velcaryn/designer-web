import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey } from '@/lib/cloud/field/geo';
import { sanitizeNewPlace, placeLocationFields, MAX_STOPS_PER_DAY } from '@/lib/cloud/field/constants';
import { VISITS, visitableClient, findSamePlace, placeSnapshot, nextSeq, publicVisit } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/visits { clientId } or { newPlace: { name, placeType, area, address, phone, geo?, mapsUrl? } }
 * An unplanned stop for today. A new place is saved as a customer, so the
 * rep can quote or invoice it. It is pinned from its Google Maps link when the
 * rep pasted one, otherwise at its first check-in. A new place that is a
 * customer already (findSamePlace) is not made twice: the visit goes to that
 * customer, and the answer says samePlace.
 */
export async function POST(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db, employeeId } = ctx;
        const tenantId = user.tenantId;
        const body = await req.json().catch(() => ({}));
        const date = istDayKey();

        const count = await db.collection(VISITS).countDocuments({ tenantId, employeeId, date });
        if (count >= MAX_STOPS_PER_DAY) return NextResponse.json({ error: `A day holds at most ${MAX_STOPS_PER_DAY} visits.` }, { status: 400 });

        let client = null;
        let samePlace = false;
        if (body.clientId) {
            client = await visitableClient(db, tenantId, body.clientId);
            if (!client) return NextResponse.json({ error: 'That customer was not found.' }, { status: 404 });
        } else {
            const p = sanitizeNewPlace(body.newPlace);
            if (!p.name) return NextResponse.json({ error: 'Give the place a name.' }, { status: 400 });
            client = await findSamePlace(db, tenantId, p);
            if (client) {
                // Typed in again: visit the customer it already is, and give it
                // the link's pin and link only where it has none.
                samePlace = true;
                const fill = placeLocationFields(p);
                if (client.geo) delete fill.geo;
                if (client.mapsUrl) delete fill.mapsUrl;
                if (Object.keys(fill).length) {
                    await db.collection('tenant_clients').updateOne({ _id: client._id, ...(fill.geo ? { geo: null } : {}) }, { $set: { ...fill, updatedAt: new Date() } });
                    client = { ...client, ...fill };
                }
            } else {
                const doc = {
                    tenantId, name: p.name, contactPerson: p.contactPerson, phone: p.phone, email: '', address: p.address, gstin: '',
                    drugLicenceNo: '', registrationNo: '', roles: ['customer'], company: '', panNumber: '', paymentTerms: '',
                    notes: `Added from the field app by ${employee.name}.`, placeType: p.placeType, area: p.area, ...placeLocationFields(p),
                    addedBy: { employeeId, name: employee.name, via: 'field' },
                    createdAt: new Date(), updatedAt: new Date(),
                };
                const r = await db.collection('tenant_clients').insertOne(doc);
                client = { ...doc, _id: r.insertedId };
            }
        }

        const open = await db.collection(VISITS).findOne({ tenantId, employeeId, date, clientId: String(client._id), status: { $in: ['planned', 'in_progress'] } });
        if (open) return NextResponse.json({ success: true, existing: true, samePlace, visit: publicVisit(open) });

        const visit = {
            tenantId, employeeId, employeeName: employee.name, date,
            seq: await nextSeq(db, tenantId, employeeId, date),
            planned: false, clientId: String(client._id), place: placeSnapshot(client),
            purpose: '', status: 'planned', contacts: [], photos: [], documents: [],
            assignedBy: { userId: String(user.sub), name: employee.name, via: 'field' },
            createdAt: new Date(), updatedAt: new Date(),
        };
        const r = await db.collection(VISITS).insertOne(visit);
        return NextResponse.json({ success: true, samePlace, visit: publicVisit({ ...visit, _id: r.insertedId }) }, { status: 201 });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/visits') }, { status: 500 });
    }
}
