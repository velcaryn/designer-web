import crypto from 'crypto';
import clientPromise, { DB_NAME } from '@/lib/mongodb';
import { nextRunFrom } from '@/lib/erpHelpers';
import { safeError } from '@/lib/apiError';
import { postSalesVoucherFromInvoice } from '@/lib/cloud/accounting/voucherEngine';
import { postToLedger } from '@/lib/cloud/accounting/postingBridge';
import { resolveInvoiceSettings } from '@/lib/cloud/invoice/settings';
import { prepareMoney, numberFor, sellerInfoOf, sellerSnapshot } from '@/lib/cloud/invoice/issue';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cron/generate-recurring-invoices
 * Phase 8b - scans every active recurring schedule across all tenants whose nextRunDate
 * has arrived, generates the actual Invoice document (tenant_documents), advances the
 * schedule, and stops it automatically once its endDate has passed. Mirrors the auth
 * pattern of the existing /api/cron/process-emails (Bearer CRON_SECRET), and the database
 * name every other cloud route uses (lib/mongodb.js).
 */
export async function GET(req) {
    const authHeader = req.headers.get('authorization');
    if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
        return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const client = await clientPromise;
        const db = client.db(DB_NAME);
        const now = new Date();

        const due = await db.collection('erp_recurring_invoices').find({
            active: true,
            nextRunDate: { $lte: now },
        }).toArray();

        const results = [];
        for (const schedule of due) {
            try {
                const tenant = await db.collection('tenants').findOne({ tenantId: schedule.tenantId });
                /*
                 * Numbered from the same counter and priced by the same
                 * arithmetic as an invoice raised by hand (lib/cloud/invoice),
                 * so a recurring invoice can neither repeat a number nor carry
                 * totals that were worked out once, months ago, in a browser.
                 * It does not issue stock: a schedule has no warehouse.
                 */
                const settings = resolveInvoiceSettings(tenant);
                const prepared = await prepareMoney(db, {
                    tenant, settings, rawLines: schedule.lineItems, issuing: true, docType: 'Invoice',
                    body: { customer: schedule.customer, discountType: 'percent', discountRate: schedule.discountRate || 0, skipStock: true },
                });
                if (prepared.error) throw new Error(prepared.error);
                const docNumber = await numberFor(db, { tenant, settings, docType: 'Invoice', date: now });
                const secretKey = crypto.randomBytes(10).toString('hex');

                const invoiceDoc = {
                    tenantId: schedule.tenantId,
                    businessName: tenant?.businessName,
                    brandColor: tenant?.branding?.customHexColor || '#4A1088',
                    docType: 'Invoice',
                    docNumber,
                    secretKey,
                    status: 'sent',
                    dueDate: null,
                    recurringScheduleId: schedule._id.toString(),
                    customer: schedule.customer,
                    ...prepared.money,
                    issuedAt: now,
                    currency: schedule.currency,
                    notes: schedule.notes,
                    termsText: settings.terms || '',
                    brandLogo: tenant?.branding?.brandLogo || '',
                    letterheadPage1: tenant?.branding?.letterheadPage1 || '',
                    letterheadPage2: tenant?.branding?.letterheadPage2 || '',
                    useUploadedLetterhead: tenant?.branding?.useUploadedLetterhead || false,
                    sellerInfo: sellerInfoOf(tenant),
                    ...sellerSnapshot(tenant, settings),
                    printLayout: settings.wholesaleLayout ? 'wholesale' : 'standard',
                    paperSize: settings.paperSize,
                    billType: 'Credit',
                    companyTag1: tenant?.companyTag1 || '',
                    companyTag2: tenant?.companyTag2 || '',
                    companyTag3: tenant?.companyTag3 || '',
                    createdAt: now,
                    updatedAt: now,
                    // The GST split comes with prepared.money (buildTaxBlock via
                    // priceInvoice), the same block a manual invoice stores.
                };

                const inserted = await db.collection('tenant_documents').insertOne(invoiceDoc);

                /*
                 * POST THE SALES VOUCHER. This was the sharpest gap in the whole
                 * module: the cron raised real invoices and never told the
                 * ledger, so a tenant on monthly retainers watched their books
                 * drift further from reality every single month, with nobody
                 * looking. Manual invoices posted; automatic ones did not.
                 *
                 * Idempotent by sourceRef, which matters more here than anywhere
                 * else - a cron that is retried, or that runs twice because two
                 * instances woke up together, must not double-bill the ledger.
                 */
                await postToLedger(db, {
                    tenantId: schedule.tenantId,
                    collection: 'tenant_documents',
                    documentId: inserted.insertedId,
                    label: 'recurring invoice',
                }, () => postSalesVoucherFromInvoice(
                    db,
                    schedule.tenantId,
                    { ...invoiceDoc, _id: inserted.insertedId },
                    'system:recurring-invoice'
                ));

                const nextRunDate = nextRunFrom(schedule.nextRunDate, schedule.frequency);
                const pastEnd = schedule.endDate && nextRunDate > new Date(schedule.endDate);

                await db.collection('erp_recurring_invoices').updateOne(
                    { _id: schedule._id },
                    { $set: { nextRunDate, lastGeneratedAt: now, active: !pastEnd, updatedAt: now }, $inc: { generatedCount: 1 } }
                );

                results.push({ tenantId: schedule.tenantId, docNumber, stopped: pastEnd });
            } catch (err) {
                results.push({ tenantId: schedule.tenantId, error: err.message });
            }
        }

        return Response.json({ success: true, processed: results.length, results });
    } catch (error) {
        console.error('Cron Recurring Invoice Error:', error);
        return Response.json({ success: false, error: safeError(error, '/api/cron/generate-recurring-invoices') }, { status: 500 });
    }
}
