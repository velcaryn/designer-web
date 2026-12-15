/**
 * The approval of invoices made in the field app.
 *
 * A rep's invoice is stored as a draft with approval.status 'pending'. It
 * leaves that state in one of two ways, both from the dashboard:
 *
 *   - an admin issues it through the ordinary Documents form (the documents
 *     [id] PUT), which numbers it, takes the stock out and posts the voucher;
 *     approveIssued() then records who approved it and tells the rep;
 *   - an admin sends it back with a note (POST documents/[id]/send-back);
 *     sendBack() records the note and tells the rep.
 *
 * Either way the visit's copy of the document is kept in step, so the rep's
 * visit screen and the reports show the same status as Documents.
 */
import { VISITS } from './server';
import { formatRupees } from './constants';
import { createdByOf } from '../invoice/create';
import { notify } from '../notify';

export const APPROVAL_OPEN = ['pending', 'sent_back'];

/** True for a draft invoice from the field app that still needs a decision. */
export function awaitsApproval(doc) {
    return doc?.docType === 'Invoice' && doc?.status === 'draft' && APPROVAL_OPEN.includes(doc?.approval?.status);
}

async function syncVisitCopy(db, tenantId, docId, fields) {
    const set = {};
    for (const [k, v] of Object.entries(fields)) set[`documents.$.${k}`] = v;
    await db.collection(VISITS).updateMany({ tenantId, 'documents.docId': docId }, { $set: set });
}

/** After a pending field invoice has been issued from the dashboard. */
export async function approveIssued(db, { user, doc, docNumber, grandTotal }) {
    const docId = String(doc._id);
    const now = new Date();
    await db.collection('tenant_documents').updateOne({ _id: doc._id, tenantId: user.tenantId }, {
        $set: { 'approval.status': 'approved', 'approval.decidedAt': now, 'approval.decidedBy': createdByOf(user, 'dashboard') },
        $unset: { 'approval.note': '' },
    });
    await syncVisitCopy(db, user.tenantId, docId, { status: 'issued', docNumber: docNumber || null, grandTotal: grandTotal || 0 });
    if (doc.createdBy?.userId) {
        await notify(db, {
            tenantId: user.tenantId, audience: { userId: doc.createdBy.userId }, kind: 'invoice_approved',
            title: `✅ Invoice ${docNumber || ''} approved`.trim(),
            body: `${doc.customer?.name || 'Your invoice'} · ${formatRupees(grandTotal)}. It is issued and ready to share.`,
            link: '/cloud/field/sell',
            refs: { documentId: docId },
            actor: { userId: String(user.sub), name: user.name || user.username || '' },
        });
    }
}

/** Keeps the visit's copy of a still-pending invoice in step after an admin edits it. */
export async function refreshPendingCopy(db, { tenantId, doc, grandTotal }) {
    await syncVisitCopy(db, tenantId, String(doc._id), { grandTotal: grandTotal || 0 });
}

/** Send a pending field invoice back to the rep with a note. */
export async function sendBack(db, { user, doc, note }) {
    const docId = String(doc._id);
    const now = new Date();
    const r = await db.collection('tenant_documents').updateOne(
        { _id: doc._id, tenantId: user.tenantId, status: 'draft', 'approval.status': 'pending' },
        { $set: { 'approval.status': 'sent_back', 'approval.note': note, 'approval.decidedAt': now, 'approval.decidedBy': createdByOf(user, 'dashboard'), updatedAt: now } },
    );
    if (!r.matchedCount) return false;
    await syncVisitCopy(db, user.tenantId, docId, { status: 'sent_back' });
    if (doc.createdBy?.userId) {
        await notify(db, {
            tenantId: user.tenantId, audience: { userId: doc.createdBy.userId }, kind: 'invoice_sent_back',
            title: `↩️ Invoice for ${doc.customer?.name || 'a customer'} sent back`,
            body: note,
            link: '/cloud/field/sell',
            refs: { documentId: docId },
            actor: { userId: String(user.sub), name: user.name || user.username || '' },
        });
    }
    return true;
}
