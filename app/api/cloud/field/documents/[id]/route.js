import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { VISITS } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/**
 * DELETE /api/cloud/field/documents/[id] - withdraw one of the rep's own
 * invoices while it is still waiting for approval or was sent back. Anything
 * issued stays: it is in the books.
 */
export async function DELETE(req, context) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const doc = await db.collection('tenant_documents').findOne({ _id: new ObjectId(id), tenantId: user.tenantId, 'createdBy.employeeId': employeeId, 'createdBy.via': 'field' });
        if (!doc) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const withdrawable = doc.docType === 'Invoice' && doc.status === 'draft' && ['pending', 'sent_back'].includes(doc.approval?.status);
        if (!withdrawable) return NextResponse.json({ error: 'Only an invoice still waiting for approval can be withdrawn.' }, { status: 409 });
        await db.collection('tenant_documents').deleteOne({ _id: doc._id, tenantId: user.tenantId, status: 'draft' });
        await db.collection(VISITS).updateMany({ tenantId: user.tenantId, 'documents.docId': id }, { $pull: { documents: { docId: id } } });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/field/documents/[id]') }, { status: 500 });
    }
}
