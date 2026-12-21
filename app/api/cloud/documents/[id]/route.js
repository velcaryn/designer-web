import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import crypto from 'crypto';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied, approvalBlocked } from '@/lib/permissions';
import { computeInvoiceStatus, computeNoteAdjustments } from '@/lib/erpHelpers';
import { resolveInvoiceSettings } from '@/lib/cloud/invoice/settings';
import { composeFields, prepareMoney, completeIssue, numberFor, cancelInvoice, alterInvoice, sellerInfoOf, sellerSnapshot, REVISIONS } from '@/lib/cloud/invoice/issue';
import { awaitsApproval, approveIssued, refreshPendingCopy } from '@/lib/cloud/field/approval';
import { VISITS } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'documents');
        if (denied) return denied;

        const { id } = await context.params;
        const db = await getCloudDb();
        const doc = await db.collection('tenant_documents').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!doc) return NextResponse.json({ error: 'Document not found.' }, { status: 404 });

        if (!doc.brandLogo) {
            const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
            if (tenant?.branding?.brandLogo) doc.brandLogo = tenant.branding.brandLogo;
        }

        const out = { ...doc, _id: doc._id.toString() };
        if (doc.docType === 'Invoice') {
            const [payments, noteAdjustments] = await Promise.all([
                db.collection('erp_payments').find({ tenantId: user.tenantId, documentId: id }).toArray(),
                computeNoteAdjustments(user.tenantId, [id]),
            ]);
            const paidAmount = payments.reduce((s, p) => s + p.amount, 0);
            const effectivePaid = paidAmount + (noteAdjustments.get(id) || 0);
            out.paidAmount = effectivePaid;
            out.balanceDue = (doc.grandTotal || 0) - effectivePaid;
            out.computedStatus = computeInvoiceStatus(doc, effectivePaid);
        }
        // Earlier versions of an altered invoice: when, by whom, and the
        // total each one carried.
        if (doc.revision) {
            const revs = await db.collection(REVISIONS).find({ tenantId: user.tenantId, documentId: String(doc._id) }, { projection: { version: 1, replacedAt: 1, replacedBy: 1, 'snapshot.grandTotal': 1, 'snapshot.issuedAt': 1 } }).sort({ version: 1 }).toArray();
            out.revisions = revs.map(r => ({ version: r.version, replacedAt: r.replacedAt, replacedBy: r.replacedBy, grandTotal: r.snapshot?.grandTotal ?? null }));
        }

        return NextResponse.json({ document: out });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/documents/[id]') }, { status: 500 });
    }
}

// Fields an issued invoice may still change: none of them touch an amount,
// a line, the customer or the number.
const LOCKED_EDITABLE = ['dueDate', 'notes', 'termsText', 'orderReferences', 'paperSize', 'printLayout', 'columns', 'templateId', 'hideDocumentDetails'];
const MONEY_KEYS = ['lineItems', 'customer', 'discountRate', 'discountType', 'discountFlatValue', 'freightAmount', 'freightTaxRate', 'taxType', 'placeOfSupply', 'docNumber'];

export async function PUT(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'documents');
        if (denied) return denied;

        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Invalid document ID' }, { status: 400 });
        const body = await req.json();
        const db = await getCloudDb();

        const existing = await db.collection('tenant_documents').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!existing) return NextResponse.json({ error: 'Document not found.' }, { status: 404 });
        const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId });
        if (!tenant) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 });
        const settings = resolveInvoiceSettings(tenant);

        if (body.action === 'cancel') {
            const r = await cancelInvoice(db, { tenant, user, doc: existing, reason: body.reason });
            if (r.error) return NextResponse.json({ error: r.error }, { status: r.status || 400 });
            return NextResponse.json({ success: true, ...r });
        }

        /*
         * An issued invoice is locked. Its amounts are in the sales register,
         * its goods have left stock and its voucher is in the books; editing it
         * in place used to change the paper while the books kept the old
         * figures. Corrections go through cancel or a credit / debit note.
         */
        const isInvoice = existing.docType === 'Invoice';

        // Altering an issued invoice in place: the owner pressed "Save
        // changes" on it and confirmed. lib/cloud/invoice/issue.js
        if (body.alter === true && isInvoice && existing.status !== 'draft') {
            const r = await alterInvoice(db, { tenant, settings, user, existing, body });
            if (r.error) return NextResponse.json({ error: r.error }, { status: r.status || 400 });
            return NextResponse.json({ success: true, docNumber: existing.docNumber, secretKey: existing.secretKey, ...r });
        }

        // Changing only the paper (from the Documents list, or the form's
        // paper switch) never reprices or renumbers: on a quote too it takes
        // the same narrow path as an issued invoice.
        const PAPER_KEYS = ['paperSize', 'printLayout'];
        const bodyKeys = Object.keys(body || {});
        const paperOnly = bodyKeys.length > 0 && bodyKeys.every(k => PAPER_KEYS.includes(k));
        if ((isInvoice && existing.status !== 'draft') || paperOnly) {
            const touchesMoney = MONEY_KEYS.some(k => body[k] !== undefined && JSON.stringify(body[k]) !== JSON.stringify(existing[k]));
            const statusChange = body.status !== undefined && body.status !== existing.status;
            if (touchesMoney || statusChange) {
                return NextResponse.json({
                    error: `Invoice ${existing.docNumber} has been issued and can no longer be edited. Cancel it, or issue a credit or debit note against it.`,
                }, { status: 409 });
            }
            const update = { updatedAt: new Date() };
            const fields = composeFields({ ...existing, ...body }, settings);
            for (const k of LOCKED_EDITABLE) {
                if (body[k] === undefined) continue;
                if (k === 'templateId') {
                    const template = body.templateId && ObjectId.isValid(body.templateId)
                        ? await db.collection('tenant_templates').findOne({ _id: new ObjectId(body.templateId), tenantId: user.tenantId })
                        : null;
                    update.templateId = template ? template._id.toString() : null;
                    update.templateConfig = template ? template.config : null;
                } else {
                    update[k] = fields[k];
                }
            }
            await db.collection('tenant_documents').updateOne({ _id: existing._id, tenantId: user.tenantId }, { $set: update });
            return NextResponse.json({ success: true, docNumber: existing.docNumber, secretKey: existing.secretKey });
        }

        // A draft (or a quote): the request is merged over what is stored and
        // everything is recomputed, exactly as on create.
        const source = { ...existing, ...body };
        const nextStatus = body.status === 'sent' ? 'sent' : (body.status === 'draft' ? 'draft' : existing.status);
        const issuing = nextStatus === 'sent' && existing.status !== 'sent';
        const fields = composeFields(source, settings);
        const prepared = await prepareMoney(db, { tenant, settings, body: source, rawLines: source.lineItems, issuing, docType: existing.docType });
        if (prepared.error) return NextResponse.json({ error: prepared.error }, { status: prepared.status || 400 });
        const { money, stockPlan, warehouse } = prepared;

        // Approval Workflows (Phase 8c): a 'custom' sub-user sending a Quote/Invoice over
        // the tenant's configured threshold is blocked - only an owner/admin can send it.
        // Checked against the recomputed total, not the one the browser sent.
        if (issuing) {
            const blocked = approvalBlocked(user, tenant, isInvoice ? 'invoice' : 'quote', money.grandTotal);
            if (blocked) return blocked;
        }

        let docNumber = existing.docNumber || null;
        if (isInvoice && settings.numbering === 'fy') {
            if (issuing) docNumber = await numberFor(db, { tenant, settings, docType: 'Invoice' });
        } else if (body.docNumber !== undefined && String(body.docNumber).trim()) {
            docNumber = String(body.docNumber).trim().slice(0, 100);
        } else if (!docNumber && (issuing || !isInvoice)) {
            docNumber = await numberFor(db, { tenant, settings, docType: existing.docType });
        }

        const { placeOfSupplyInput, ...rest } = fields;
        const update = {
            ...rest,
            ...money,
            status: nextStatus,
            docNumber,
            secretKey: existing.secretKey || crypto.randomBytes(10).toString('hex'),
            sellerInfo: sellerInfoOf(tenant),
            ...sellerSnapshot(tenant, settings),
            warehouseId: warehouse ? String(warehouse._id) : (body.warehouseId ? String(body.warehouseId).slice(0, 40) : existing.warehouseId || null),
            ...(issuing ? { issuedAt: new Date() } : {}),
            updatedAt: new Date(),
        };
        if (body.templateId !== undefined) {
            const template = body.templateId && ObjectId.isValid(body.templateId)
                ? await db.collection('tenant_templates').findOne({ _id: new ObjectId(body.templateId), tenantId: user.tenantId })
                : null;
            update.templateId = template ? template._id.toString() : null;
            update.templateConfig = template ? template.config : null;
        }
        for (const k of ['companyTag1', 'companyTag2', 'companyTag3']) update[k] = tenant[k] || '';
        update.brandLogo = tenant.branding?.brandLogo || existing.brandLogo || '';

        await db.collection('tenant_documents').updateOne({ _id: existing._id, tenantId: user.tenantId }, { $set: update });

        const warnings = issuing && isInvoice
            ? await completeIssue(db, { tenant, user, docId: existing._id, doc: { ...existing, ...update }, stockPlan, warehouse })
            : [];

        // An invoice from the field app: issuing it is the approval, and the
        // rep is told. Saved without issuing, it stays pending and the visit's
        // copy picks up the new total. (lib/cloud/field/approval.js)
        if (isInvoice && awaitsApproval(existing)) {
            if (issuing) await approveIssued(db, { user, doc: existing, docNumber: update.docNumber, grandTotal: update.grandTotal });
            else await refreshPendingCopy(db, { tenantId: user.tenantId, doc: existing, grandTotal: update.grandTotal });
        }

        return NextResponse.json({
            success: true,
            docNumber: update.docNumber,
            secretKey: update.secretKey,
            grandTotal: update.grandTotal,
            warnings,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/documents/[id]') }, { status: 500 });
    }
}

export async function DELETE(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'documents');
        if (denied) return denied;

        const { id } = await context.params;
        const db = await getCloudDb();

        // Only allow deleting drafts
        const doc = await db.collection('tenant_documents').findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!doc) return NextResponse.json({ error: 'Document not found.' }, { status: 404 });
        if (doc.status === 'sent') return NextResponse.json({ error: 'Cannot delete a sent document.' }, { status: 400 });
        // An issued invoice stays on file even once cancelled, so its number
        // is accounted for in the series.
        if (doc.docType === 'Invoice' && doc.status !== 'draft') {
            return NextResponse.json({ error: 'An issued invoice cannot be deleted. Cancel it instead.' }, { status: 400 });
        }

        await db.collection('tenant_documents').deleteOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        // A field invoice deleted before approval leaves its visit too.
        if (doc.visitId) await db.collection(VISITS).updateMany({ tenantId: user.tenantId, 'documents.docId': id }, { $pull: { documents: { docId: id } } });
        return NextResponse.json({ success: true });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'DELETE /api/cloud/documents/[id]') }, { status: 500 });
    }
}
