import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser, ownVisit } from '@/lib/cloud/field/auth';
import { istDayKey, isDayKey, directionsLink } from '@/lib/cloud/field/geo';
import { sanitizeContacts, sanitizeNotes, OUTCOME_KEYS } from '@/lib/cloud/field/constants';
import { VISITS, publicVisit } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/field/visits/[id] - one of the rep's visits, with the place's contacts and its documents' state. */
export async function GET(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db } = ctx;
        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });

        const client = visit.clientId && ObjectId.isValid(visit.clientId)
            ? await db.collection('tenant_clients').findOne({ _id: new ObjectId(visit.clientId), tenantId: user.tenantId }, { projection: { name: 1, phone: 1, contactPerson: 1, address: 1, area: 1, placeType: 1, geo: 1, mapsUrl: 1, fieldContacts: 1 } })
            : null;
        const docIds = (visit.documents || []).map(d => d.docId).filter(x => ObjectId.isValid(x)).map(x => new ObjectId(x));
        const docs = docIds.length
            ? await db.collection('tenant_documents').find({ _id: { $in: docIds }, tenantId: user.tenantId }, { projection: { docType: 1, docNumber: 1, status: 1, approval: 1, grandTotal: 1, secretKey: 1 } }).toArray()
            : [];
        return NextResponse.json({
            visit: publicVisit(visit),
            place: client ? {
                name: client.name, phone: client.phone || '', contactPerson: client.contactPerson || '', address: client.address || '',
                area: client.area || '', pinned: !!client.geo, directions: directionsLink(client),
                knownContacts: (client.fieldContacts || []).map(c => ({ name: c.name, designation: c.designation, phone: c.phone, email: c.email })),
            } : null,
            documents: docs.map(d => ({
                _id: String(d._id), docType: d.docType, docNumber: d.docNumber || null, status: d.status,
                approval: d.approval?.status || null, sentBackNote: d.approval?.note || '', grandTotal: d.grandTotal,
                link: d.docNumber && d.secretKey && d.status !== 'draft' ? `/cloud/doc/${encodeURIComponent(d.docNumber)}/${d.secretKey}` : null,
                pdf: d.docNumber && d.secretKey && d.status !== 'draft' ? `/api/cloud/documents/${d._id}/pdf?key=${d.secretKey}` : null,
            })),
            isToday: visit.date === istDayKey(),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/visits/[id]') }, { status: 500 });
    }
}

/**
 * PATCH /api/cloud/field/visits/[id] { notes?, contacts?, outcome?, nextFollowUp? }
 * Saves what the rep has typed so far. Open on a checked-in visit, and on a
 * completed one until the end of that day, so a detail remembered in the
 * auto-rickshaw can still be added.
 */
export async function PATCH(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { db } = ctx;
        const { id } = await context.params;
        const visit = await ownVisit(db, ctx, id);
        if (!visit) return NextResponse.json({ error: 'Visit not found.' }, { status: 404 });
        const editable = visit.status === 'in_progress' || (visit.status === 'completed' && visit.date === istDayKey());
        if (!editable) return NextResponse.json({ error: 'This visit can no longer be changed.' }, { status: 409 });

        const body = await req.json().catch(() => ({}));
        const set = { updatedAt: new Date() };
        if (body.notes !== undefined) set.notes = sanitizeNotes(body.notes);
        if (body.contacts !== undefined) set.contacts = sanitizeContacts(body.contacts);
        if (body.outcome !== undefined) set.outcome = OUTCOME_KEYS.includes(body.outcome) ? body.outcome : '';
        if (body.nextFollowUp !== undefined) set.nextFollowUp = isDayKey(body.nextFollowUp) ? body.nextFollowUp : null;
        await db.collection(VISITS).updateOne({ _id: visit._id }, { $set: set });
        return NextResponse.json({ success: true, visit: publicVisit({ ...visit, ...set }) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PATCH /api/cloud/field/visits/[id]') }, { status: 500 });
    }
}
