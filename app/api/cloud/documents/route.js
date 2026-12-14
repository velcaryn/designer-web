import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import crypto from 'crypto';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied, approvalBlocked } from '@/lib/permissions';
import { computeInvoiceStatus, computeNoteAdjustments } from '@/lib/erpHelpers';
import { resolveInvoiceSettings } from '@/lib/cloud/invoice/settings';
import { peekDocumentNumber } from '@/lib/cloud/invoice/server';
import { composeFields, prepareMoney, completeIssue, numberFor, sellerInfoOf, sellerSnapshot } from '@/lib/cloud/invoice/issue';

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
        const docType = ['Invoice', 'Quote'].includes(body.docType) ? body.docType : 'Quote';
        const status = body.status === 'draft' ? 'draft' : 'sent';
        const issuing = status !== 'draft';

        const db = await getCloudDb();
        const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
        if (!tenant) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });
        const settings = resolveInvoiceSettings(tenant);

        /*
         * Every amount is recomputed here from the lines (lib/cloud/invoice/
         * calc.js). Totals in the request are ignored: the browser shows the
         * same arithmetic, but the stored invoice never trusts it.
         */
        const fields = composeFields(body, settings);
        const prepared = await prepareMoney(db, { tenant, settings, body, rawLines: body.lineItems, issuing, docType });
        if (prepared.error) return NextResponse.json({ error: prepared.error }, { status: prepared.status || 400 });
        const { money, stockPlan, warehouse } = prepared;

        if (issuing) {
            const blocked = approvalBlocked(user, tenant, docType === 'Invoice' ? 'invoice' : 'quote', money.grandTotal);
            if (blocked) return blocked;
        }

        // A financial-year series is numbered only when an invoice is issued,
        // so a deleted draft never leaves a gap. Quotes are numbered at once.
        const numberNow = issuing || docType !== 'Invoice' || settings.numbering !== 'fy';
        const docNumber = numberNow
            ? await numberFor(db, { tenant, settings, docType, requested: body.docNumber })
            : null;

        // Snapshot the chosen template's config onto the document at creation time (mirrors
        // how tenant branding is already snapshotted below) - editing/deleting a template
        // later never changes documents that already used it.
        let templateId = null;
        let templateConfig = null;
        if (body.templateId && ObjectId.isValid(body.templateId)) {
            const template = await db.collection('tenant_templates').findOne({ _id: new ObjectId(body.templateId), tenantId: user.tenantId });
            if (template) {
                templateId = template._id.toString();
                templateConfig = template.config;
            }
        }

        const { placeOfSupplyInput, ...rest } = fields;
        const doc = {
            tenantId: user.tenantId,
            businessName: tenant.businessName,
            brandColor: tenant.branding?.customHexColor || '#4A1088',
            docType,
            docNumber,
            secretKey: crypto.randomBytes(10).toString('hex'),
            status,
            templateId,
            templateConfig,
            ...rest,
            ...money,
            ...(issuing ? { issuedAt: new Date() } : {}),
            ...sellerSnapshot(tenant, settings),
            brandLogo: tenant.branding?.brandLogo || '',
            signatoryImage: tenant.branding?.signatoryImage || '',
            letterheadPage1: tenant.branding?.letterheadPage1 || '',
            letterheadPage2: tenant.branding?.letterheadPage2 || '',
            useUploadedLetterhead: tenant.branding?.useUploadedLetterhead || false,
            companyTag1: tenant.companyTag1 || '',
            companyTag2: tenant.companyTag2 || '',
            companyTag3: tenant.companyTag3 || '',
            sellerInfo: sellerInfoOf(tenant),
            warehouseId: warehouse ? String(warehouse._id) : (body.warehouseId ? String(body.warehouseId).slice(0, 40) : null),
            createdAt: new Date(),
            updatedAt: new Date(),
        };

        const result = await db.collection('tenant_documents').insertOne(doc);

        // Stock out by batch, then the sales voucher: both awaited and both
        // stamped on the document, so a failure is visible, not silent.
        const warnings = issuing
            ? await completeIssue(db, { tenant, user, docId: result.insertedId, doc, stockPlan, warehouse })
            : [];

        return NextResponse.json({
            success: true,
            _id: result.insertedId.toString(),
            docNumber,
            secretKey: doc.secretKey,
            grandTotal: doc.grandTotal,
            warnings,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/documents') }, { status: 500 });
    }
}
