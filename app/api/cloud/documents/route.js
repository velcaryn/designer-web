import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { computeInvoiceStatus, computeNoteAdjustments } from '@/lib/erpHelpers';
import { resolveInvoiceSettings } from '@/lib/cloud/invoice/settings';
import { peekDocumentNumber } from '@/lib/cloud/invoice/server';
import { createDocument } from '@/lib/cloud/invoice/create';

export const dynamic = 'force-dynamic';

export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'documents');
        if (denied) return denied;

        const db = await getCloudDb();
        const { searchParams } = new URL(req.url);
        const action = searchParams.get('action');

        if (action === 'next-number') {
            const docType = searchParams.get('type') || 'Invoice';
            const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
            if (!tenant) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

            const settings = resolveInvoiceSettings(tenant);
            const type = docType === 'Invoice' ? 'Invoice' : 'Quote';
            const nextNumber = await peekDocumentNumber(db, tenant, type, { numbering: settings.numbering });
            // In a financial-year series the number is only taken when the
            // invoice is issued; until then this is what it will most likely be.
            return NextResponse.json({ nextNumber, assignedOnIssue: settings.numbering === 'fy' && type === 'Invoice', numbering: settings.numbering });
        }

        const documents = await db.collection('tenant_documents')
            .find({ tenantId: user.tenantId })
            .sort({ createdAt: -1 })
            .toArray();

        // Fold in paid-so-far per invoice (single grouped query, not N+1) so the list
        // can show a live status (partially paid / paid / overdue) instead of the
        // manually-set draft/sent flag alone.
        const invoiceIds = documents.filter(d => d.docType === 'Invoice').map(d => d._id.toString());
        const paidTotals = invoiceIds.length ? await db.collection('erp_payments').aggregate([
            { $match: { tenantId: user.tenantId, documentId: { $in: invoiceIds } } },
            { $group: { _id: '$documentId', paid: { $sum: '$amount' } } },
        ]).toArray() : [];
        const paidMap = Object.fromEntries(paidTotals.map(p => [p._id, p.paid]));
        const noteAdjustments = await computeNoteAdjustments(user.tenantId, invoiceIds);

        return NextResponse.json({
            documents: documents.map(d => {
                const out = { ...d, _id: d._id.toString() };
                if (d.docType === 'Invoice') {
                    // Credit notes count like extra payment received; debit notes add to what's owed.
                    const effectivePaid = (paidMap[out._id] || 0) + (noteAdjustments.get(out._id) || 0);
                    out.paidAmount = effectivePaid;
                    out.balanceDue = d.status === 'cancelled' ? 0 : (d.grandTotal || 0) - effectivePaid;
                    out.computedStatus = computeInvoiceStatus(d, effectivePaid);
                }
                return out;
            })
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/documents') }, { status: 500 });
    }
}

export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'documents');
        if (denied) return denied;

        const body = await req.json();
        const db = await getCloudDb();
        const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
        if (!tenant) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });

        // The one create path, shared with the field app (lib/cloud/invoice/create.js).
        const made = await createDocument(db, { user, tenant, body, via: 'dashboard' });
        if (made.error) return NextResponse.json({ error: made.error }, { status: made.status || 400 });

        return NextResponse.json({
            success: true,
            _id: made._id.toString(),
            docNumber: made.doc.docNumber,
            secretKey: made.doc.secretKey,
            grandTotal: made.doc.grandTotal,
            warnings: made.warnings,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/documents') }, { status: 500 });
    }
}
