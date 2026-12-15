/**
 * Making a quote or an invoice: the one path every screen goes through.
 *
 * The dashboard's create route and the field app's create route both call
 * createDocument, so a document is composed, priced, numbered, snapshotted,
 * stored and (when issued) taken out of stock and posted to the ledger the
 * same way whoever made it. The field route differs only in what it puts in
 * `body` (built from the records, never from the phone) and in `extra`.
 *
 * Returns { error, status } or { _id, doc, warnings }.
 */
import { ObjectId } from 'mongodb';
import crypto from 'crypto';
import { approvalBlocked } from '@/lib/permissions';
import { resolveInvoiceSettings } from './settings';
import { composeFields, prepareMoney, completeIssue, numberFor, sellerInfoOf, sellerSnapshot } from './issue';

/** Who made a document, for the record and for the field app's "my documents". */
export function createdByOf(user, via = 'dashboard') {
    return {
        userId: String(user?.sub || ''),
        name: String(user?.name || user?.username || '').slice(0, 120),
        role: user?.role || 'owner',
        employeeId: user?.employeeId ? String(user.employeeId) : null,
        via,
    };
}

export async function createDocument(db, { user, tenant, body, extra = {}, via = 'dashboard' }) {
    const docType = ['Invoice', 'Quote'].includes(body.docType) ? body.docType : 'Quote';
    const status = body.status === 'draft' ? 'draft' : 'sent';
    const issuing = status !== 'draft';
    const settings = resolveInvoiceSettings(tenant);

    /*
     * Every amount is recomputed here from the lines (lib/cloud/invoice/
     * calc.js). Totals in the request are ignored: the browser shows the
     * same arithmetic, but the stored invoice never trusts it.
     */
    const fields = composeFields(body, settings);
    const prepared = await prepareMoney(db, { tenant, settings, body, rawLines: body.lineItems, issuing, docType });
    if (prepared.error) return { error: prepared.error, status: prepared.status || 400 };
    const { money, stockPlan, warehouse } = prepared;

    if (issuing) {
        const blocked = approvalBlocked(user, tenant, docType === 'Invoice' ? 'invoice' : 'quote', money.grandTotal);
        if (blocked) return { error: (await blocked.json()).error, status: 403 };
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
        const template = await db.collection('tenant_templates').findOne({ _id: new ObjectId(body.templateId), tenantId: tenant.tenantId });
        if (template) {
            templateId = template._id.toString();
            templateConfig = template.config;
        }
    }

    const { placeOfSupplyInput, ...rest } = fields;
    const doc = {
        tenantId: tenant.tenantId,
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
        createdBy: createdByOf(user, via),
        ...extra,
        createdAt: new Date(),
        updatedAt: new Date(),
    };

    const result = await db.collection('tenant_documents').insertOne(doc);

    // Stock out by batch, then the sales voucher: both awaited and both
    // stamped on the document, so a failure is visible, not silent.
    const warnings = issuing
        ? await completeIssue(db, { tenant, user, docId: result.insertedId, doc, stockPlan, warehouse })
        : [];

    return { _id: result.insertedId, doc: { ...doc, _id: result.insertedId }, warnings };
}
