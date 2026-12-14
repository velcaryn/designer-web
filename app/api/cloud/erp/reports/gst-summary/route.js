import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/erp/reports/gst-summary?month=1-12&year=YYYY
 * Output tax (collected on sent/paid Invoices) vs. input tax (paid on confirmed+ POs)
 * for a given month, broken down by tax rate - the filing-prep view. Defaults to the
 * current month if no query params are given.
 */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

        const denied = permissionDenied(user, 'accounting');
        if (denied) return denied;

        const { searchParams } = new URL(req.url);
        const now = new Date();
        const month = parseInt(searchParams.get('month'), 10) || (now.getMonth() + 1);
        const year = parseInt(searchParams.get('year'), 10) || now.getFullYear();
        const periodStart = new Date(year, month - 1, 1);
        const periodEnd = new Date(year, month, 1);

        const db = await getCloudDb();
        const tenantId = user.tenantId;

        const [invoices, purchaseOrders] = await Promise.all([
            db.collection('tenant_documents').find({
                tenantId, docType: 'Invoice', status: { $nin: ['draft', 'cancelled'] },
                createdAt: { $gte: periodStart, $lt: periodEnd },
            }).toArray(),
            // Input credit exists once the goods and the supplier's bill have
            // arrived, so only received orders count, in the month of the
            // supplier's bill (as GSTR-2B has it), else of the receipt.
            db.collection('erp_purchase_orders').find({
                tenantId, status: { $in: ['received', 'billed', 'paid'] },
                createdAt: { $lt: periodEnd },
            }).toArray().then(list => list.filter(po => {
                const when = new Date(po.supplierBill?.date || po.receivedAt || po.createdAt);
                return when >= periodStart && when < periodEnd;
            })),
        ]);

        const outputByRate = {};
        let outputTaxTotal = 0;
        for (const inv of invoices) {
            // An invoice priced on the server stores its tax per rate exactly,
            // after bill discount and with freight; re-deriving it from line
            // prices would miss both.
            if (inv.calcVersion >= 2 && Array.isArray(inv.taxSlabs)) {
                for (const slab of inv.taxSlabs) {
                    const key = `${slab.rate || 0}%`;
                    outputByRate[key] = (outputByRate[key] || 0) + (slab.tax || 0);
                    outputTaxTotal += slab.tax || 0;
                }
                continue;
            }
            for (const line of inv.lineItems || []) {
                const lineTax = (line.totalPrice || 0) * (line.taxRate || 0) / 100;
                const key = `${line.taxRate || 0}%`;
                outputByRate[key] = (outputByRate[key] || 0) + lineTax;
                outputTaxTotal += lineTax;
            }
        }

        const inputByRate = {};
        let inputTaxTotal = 0;
        for (const po of purchaseOrders) {
            for (const line of po.lineItems || []) {
                const lineTax = (line.totalPrice || 0) * (line.taxRate || 0) / 100;
                const key = `${line.taxRate || 0}%`;
                inputByRate[key] = (inputByRate[key] || 0) + lineTax;
                inputTaxTotal += lineTax;
            }
        }

        // Sums of paise-exact figures still pick up float noise (0.1 + 0.2);
        // a filing view shows rupees and paise.
        const r2 = n => Math.round(n * 100) / 100;
        const r2map = m => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r2(v)]));
        return NextResponse.json({
            period: { month, year },
            outputTax: { total: r2(outputTaxTotal), byRate: r2map(outputByRate), invoiceCount: invoices.length },
            inputTax: { total: r2(inputTaxTotal), byRate: r2map(inputByRate), poCount: purchaseOrders.length },
            netPayable: r2(outputTaxTotal - inputTaxTotal),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/reports/gst-summary') }, { status: 500 });
    }
}
