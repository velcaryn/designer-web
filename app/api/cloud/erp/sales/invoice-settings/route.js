import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { sanitizeInvoiceSettings, resolveInvoiceSettings } from '@/lib/cloud/invoice/settings';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/sales/invoice-settings
 * The invoicing settings in force for the caller's company. Any signed-in
 * user may read them: the invoice form needs them to lay itself out. The bank
 * details here are the ones printed on every invoice, so nothing is revealed
 * that a customer does not already see.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const db = await getCloudDb();
        const tenant = await db.collection('tenants').findOne({ tenantId: user.tenantId }, { projection: { invoiceSettings: 1 } });
        return NextResponse.json({ settings: resolveInvoiceSettings(tenant) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/sales/invoice-settings') }, { status: 500 });
    }
}

/**
 * PUT /api/cloud/erp/sales/invoice-settings
 * A workspace setting, so it needs the config module. Only known fields are
 * stored (sanitizeInvoiceSettings). Issued invoices are unaffected: each one
 * keeps the layout, paper and bank details it was issued with.
 */
export async function PUT(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'config');
        if (denied) return denied;

        const body = await req.json().catch(() => ({}));
        const raw = body?.settings ?? body;
        const settings = sanitizeInvoiceSettings(raw);
        // A mistyped UPI ID would print a QR that pays nobody; say so instead
        // of quietly saving it blank.
        if (raw && typeof raw.upiId === 'string' && raw.upiId.trim() && !settings.upiId) {
            return NextResponse.json({ error: 'That UPI ID does not look right. It should read like 9944788655@upi.' }, { status: 400 });
        }

        const db = await getCloudDb();
        const result = await db.collection('tenants').updateOne(
            { tenantId: user.tenantId },
            { $set: { invoiceSettings: settings, updatedAt: new Date() } }
        );
        if (result.matchedCount === 0) return NextResponse.json({ error: 'Tenant record not found.' }, { status: 404 });

        return NextResponse.json({ success: true, settings: resolveInvoiceSettings({ invoiceSettings: settings }) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PUT /api/cloud/erp/sales/invoice-settings') }, { status: 500 });
    }
}
