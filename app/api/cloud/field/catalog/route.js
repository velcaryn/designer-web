import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { loadBatchBalances } from '@/lib/cloud/inventory/stockServer';
import { resolveIssueWarehouse } from '@/lib/cloud/invoice/server';
import { unitChoices, packOf, describeStock } from '@/lib/cloud/inventory/units';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/field/catalog - what the rep can sell: list price and MRP per
 * base unit, GST, the units a line can be in, and the stock he can promise
 * (unexpired, in the warehouse invoices issue from). Never the cost price or
 * the supplier: a rep sees the price list, not the margin.
 *
 * The December 2026 price list is loaded as items, so every product on it is
 * here with its brand (manufacturer), section, types, rate, MRP and box; those
 * with no stock simply show 0 and can still be quoted.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db } = ctx;
        const tenantId = user.tenantId;
        const [items, warehouse] = await Promise.all([
            db.collection('tenant_products').find({ tenantId }, {
                projection: { itemId: 1, name: 1, manufacturer: 1, pack: 1, unit: 1, packUnit: 1, unitsPerPack: 1, defaultUnitPrice: 1, mrp: 1, taxRate: 1, hsnCode: 1, section: 1, types: 1, listName: 1, priceListLinked: 1, priceList: 1, listOrder: 1 },
            }).sort({ name: 1 }).toArray(),
            resolveIssueWarehouse(db, tenantId, null),
        ]);
        const balances = await loadBatchBalances(db, tenantId, items.map(i => i.itemId).filter(Boolean));
        const now = Date.now();
        const available = new Map();
        for (const b of balances) {
            if (!warehouse || String(b.warehouseId) !== String(warehouse._id)) continue;
            if (!(b.qty > 0)) continue;
            if (b.expiryDate && new Date(b.expiryDate).getTime() < now) continue;
            available.set(b.itemId, (available.get(b.itemId) || 0) + b.qty);
        }
        return NextResponse.json({
            warehouse: warehouse ? warehouse.name : null,
            items: items.filter(i => i.itemId).map(i => {
                const pack = packOf(i);
                const qty = Math.round((available.get(i.itemId) || 0) * 1000) / 1000;
                return {
                    itemId: i.itemId, name: i.name, manufacturer: i.manufacturer || '', pack: i.pack || '',
                    // For the price list screen: the product as the list names it, its types, and its section.
                    // An item in stock in one size keeps its own name: two sizes priced from one row of the list
                    // (Kit Kath 20G and 22G) would otherwise be two cards that read the same.
                    title: (i.priceListLinked ? i.name : i.listName) || i.name, types: i.types || '', section: i.section || '', priceList: i.priceList || '', order: Number.isFinite(i.listOrder) ? i.listOrder : null,
                    unit: i.unit || 'Nos', packUnit: pack?.unit || null, unitsPerPack: pack?.size || 1, units: unitChoices(i),
                    price: Number(i.defaultUnitPrice) || 0, mrp: Number(i.mrp) || 0, taxRate: Number(i.taxRate) || 0,
                    stock: qty, stockText: describeStock(i, qty),
                };
            }),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/catalog') }, { status: 500 });
    }
}
