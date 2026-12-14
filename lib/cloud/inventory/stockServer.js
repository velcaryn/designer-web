/**
 * VelBiz Cloud - batch and expiry tracking (server half).
 *
 * Every route that writes to erp_stock_moves goes through here for the
 * tenant's settings and the batch balances, so the rules in
 * lib/cloud/inventory/batches.js are applied the same way by manual moves,
 * CSV import, purchase receipts and sales fulfilment.
 * scripts/check-batches.mjs fails the build if a writer stops importing this.
 */
import { resolveInventorySettings, computeBatchBalances, allocateFefo } from './batches';
import { unitFactor } from './units';

/** The tenant's inventory settings, resolved (absent means off). */
export async function loadInventorySettings(db, tenantId) {
    const tenant = await db.collection('tenants').findOne(
        { tenantId },
        { projection: { inventorySettings: 1 } }
    );
    return resolveInventorySettings(tenant);
}

/**
 * Batch balances for some items (or all), across every warehouse: lot expiry
 * is shared between warehouses, so a warehouse filter would lose it.
 */
export async function loadBatchBalances(db, tenantId, itemIds = null) {
    const filter = { tenantId };
    if (Array.isArray(itemIds)) filter.itemId = { $in: [...new Set(itemIds)] };
    const moves = await db.collection('erp_stock_moves')
        .find(filter, { projection: { itemId: 1, warehouseId: 1, type: 1, qty: 1, batchNo: 1, expiryDate: 1, mrp: 1, createdAt: 1 } })
        .toArray();
    return computeBatchBalances(moves);
}

/** Folds a planned move into an in-memory balance list, so a batch of writes checks against itself. */
export function applyToBalances(balances, move) {
    const batchNo = move.batchNo || null;
    let hit = balances.find(b => b.itemId === move.itemId && b.warehouseId === move.warehouseId && (b.batchNo || null) === batchNo);
    if (!hit) {
        const lot = batchNo ? balances.find(b => b.itemId === move.itemId && b.batchNo === batchNo && b.expiryDate) : null;
        hit = { itemId: move.itemId, warehouseId: move.warehouseId, batchNo, expiryDate: move.expiryDate || lot?.expiryDate || null, qty: 0 };
        balances.push(hit);
    }
    if (!hit.expiryDate && move.expiryDate) hit.expiryDate = move.expiryDate;
    const qty = Number(move.qty) || 0;
    hit.qty += move.type === 'out' ? -Math.abs(qty) : qty;
}

/**
 * How a sales order's lines would be issued from one warehouse, earliest
 * expiry first. Lines are matched to the catalog by name, as fulfilment
 * always has; an unmatched line has itemId null and is not issued. Lines of
 * the same item share the stock, so two lines cannot both claim one batch.
 *
 * Returns { lines: [{ index, product, itemId, qty, allocations, shortfall,
 * expiredQty }], shortfall: boolean }.
 */
export async function planFulfilment(db, tenantId, lineItems, warehouseId, settings) {
    const catalog = await db.collection('tenant_products').find({ tenantId }, { projection: { itemId: 1, name: 1, unit: 1, unitsPerPack: 1, packUnit: 1 } }).toArray();
    const byName = new Map(catalog.map(p => [String(p.name || '').trim().toLowerCase(), p]));
    const items = (lineItems || []).map((line, index) => {
        const item = byName.get(String(line.product || '').trim().toLowerCase()) || null;
        return {
            index, product: line.product, qty: Math.abs(Number(line.qty) || 0), unit: line.unit || '',
            itemId: item?.itemId || null,
            // Stock is counted in base units; a line in boxes needs box x pack size.
            factor: item ? unitFactor(item, line.unit) : 1,
        };
    });
    const balances = await loadBatchBalances(db, tenantId, items.map(l => l.itemId).filter(Boolean));
    const inLine = (n, f) => Math.round((n / f) * 1000) / 1000;

    let anyShortfall = false;
    const lines = items.map(l => {
        if (!l.itemId || !l.qty) return { ...l, allocations: [], shortfall: 0, expiredQty: 0 };
        const here = balances.filter(b => b.itemId === l.itemId && b.warehouseId === warehouseId);
        const plan = allocateFefo(here, Math.round(l.qty * l.factor * 1000) / 1000, { allowExpired: !settings.blockExpiredIssue });
        for (const a of plan.allocations) applyToBalances(balances, { itemId: l.itemId, warehouseId, type: 'out', qty: a.qty, batchNo: a.batchNo });
        if (plan.shortfall > 0) anyShortfall = true;
        // Allocations, shortfall and expired quantity read in the line's own
        // unit (what the order and its invoice show); baseQty is what moves.
        return {
            ...l,
            allocations: plan.allocations.map(a => ({ ...a, qty: inLine(a.qty, l.factor), baseQty: a.qty, mrp: a.mrp ? Math.round(a.mrp * l.factor * 10000) / 10000 : a.mrp })),
            shortfall: inLine(plan.shortfall, l.factor),
            expiredQty: inLine(plan.expiredQty || 0, l.factor),
        };
    });
    return { lines, shortfall: anyShortfall };
}
