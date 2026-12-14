/**
 * Packs and loose units. Pure, no imports: the invoice form uses it too.
 *
 * Stock is always counted in an item's base unit (`unit`, e.g. Pcs), as whole
 * numbers. An item may also be bought and sold by the pack: `packUnit` (e.g.
 * Box) holding `unitsPerPack` base units (e.g. 100). A document line in the
 * pack unit moves `qty x unitsPerPack` base units; a line in any other unit
 * moves `qty`.
 *
 * Why not count stock in packs and allow fractions? Selling 7 syringes out of
 * a box of 100 would leave 0.93 of a box, and a box of 3 cannot be split
 * exactly at all; fractional stock drifts by a thousandth here and there until
 * the shelf and the books disagree. Whole base units never do.
 *
 * Prices and MRP kept on the item and on a batch are per base unit; a line
 * shows them per its own unit (`perLineUnit`).
 *
 * An item without a pack (unitsPerPack absent or 1) has a factor of 1
 * everywhere, so it behaves exactly as it did before packs existed.
 */

const norm = (s) => String(s || '').trim().toLowerCase();

/** The item's pack, or null when it is sold only in its base unit. */
export function packOf(item) {
    const size = Math.floor(Number(item?.unitsPerPack) || 0);
    if (size <= 1) return null;
    return { size, unit: String(item?.packUnit || 'Box').trim() || 'Box', base: String(item?.unit || 'Nos').trim() || 'Nos' };
}

/** Base units in one of `unit`: the pack size for the pack unit, otherwise 1. */
export function unitFactor(item, unit) {
    const pack = packOf(item);
    if (!pack) return 1;
    return norm(unit) === norm(pack.unit) && norm(unit) !== norm(pack.base) ? pack.size : 1;
}

/** Base units for `qty` of `unit`. Rounded to whole thousandths against float noise. */
export function toBaseQty(item, qty, unit) {
    return Math.round((Number(qty) || 0) * unitFactor(item, unit) * 1000) / 1000;
}

/** A base-unit quantity expressed in `unit` (may be fractional for a pack). */
export function fromBaseQty(item, baseQty, unit) {
    return Math.round(((Number(baseQty) || 0) / unitFactor(item, unit)) * 1000) / 1000;
}

/** A per-base-unit price or MRP, as it reads per one `unit`. */
export function perLineUnit(item, perBase, unit) {
    return Math.round((Number(perBase) || 0) * unitFactor(item, unit) * 10000) / 10000;
}

/** A per-`unit` price or MRP, stored per base unit. */
export function perBaseUnit(item, perUnit, unit) {
    return Math.round(((Number(perUnit) || 0) / unitFactor(item, unit)) * 10000) / 10000;
}

/** The units a line for this item can be in: base first, then the pack. */
export function unitChoices(item) {
    const pack = packOf(item);
    const base = String(item?.unit || 'Nos').trim() || 'Nos';
    return pack ? [base, pack.unit] : [base];
}

/** "6,000 Pcs (60 Box)" for a stock balance; just "60 Pack" without a pack. */
export function describeStock(item, baseQty) {
    const pack = packOf(item);
    const q = Number(baseQty) || 0;
    const fmt = (n) => (Number.isInteger(n) ? n : Math.round(n * 1000) / 1000).toLocaleString('en-IN');
    const base = String(item?.unit || '').trim();
    if (!pack) return `${fmt(q)}${base ? ` ${base}` : ''}`;
    return `${fmt(q)} ${pack.base} (${fmt(q / pack.size)} ${pack.unit})`;
}

/** Sanitises the two pack fields from a request body. */
export function sanitizePack(body) {
    const out = {};
    if (body?.unitsPerPack !== undefined) {
        const n = Math.floor(Number(body.unitsPerPack) || 0);
        out.unitsPerPack = n >= 2 && n <= 100000 ? n : 1;
    }
    if (body?.packUnit !== undefined) out.packUnit = String(body.packUnit || '').trim().slice(0, 20);
    return out;
}
