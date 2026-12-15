import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { sanitizeReason } from '@/lib/cloud/field/constants';
import { sendBack } from '@/lib/cloud/field/approval';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/documents/[id]/send-back { note }
 *
 * Returns an invoice made in the field app to the rep who made it, with a
 * note saying what to change. Only an invoice still waiting for approval can
 * be sent back; the rep sees the note on the phone and can withdraw it.
 */
export async function POST(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'documents');
        if (denied) return denied;

        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Document not found.' }, { status: 404 });
        const body = await req.json().catch(() => ({}));
        const note = sanitizeReason(body.note);
        if (!note) return NextResponse.json({ error: 'Write a note for the rep: what should change?' }, { status: 400 });

        const db = await getCloudDb();
        const doc = await db.collection('tenant_documents').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!doc) return NextResponse.json({ error: 'Document not found.' }, { status: 404 });
        if (doc.docType !== 'Invoice' || doc.status !== 'draft' || doc.approval?.status !== 'pending') {
            return NextResponse.json({ error: 'Only an invoice from the field app that is waiting for approval can be sent back.' }, { status: 409 });
        }
        const ok = await sendBack(db, { user, doc, note });
        if (!ok) return NextResponse.json({ error: 'This invoice changed meanwhile. Reload and try again.' }, { status: 409 });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/documents/[id]/send-back') }, { status: 500 });
    }
}
