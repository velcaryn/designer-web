/**
 * Searching the product catalogue on the phone: every word typed must appear
 * somewhere in the product (its name, brand, types or section), so "needle"
 * finds the syringes with needles, the needles and the fistula needles of
 * every brand, and "cvc mediplus" narrows to MediPlus's six CVC kits. What is
 * in stock comes first, then the better name matches, then by brand, in the order the price list prints them.
 */

const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
const hay = (i) => `${i.title || i.name} ${i.name} ${i.manufacturer} ${i.types || ''} ${i.section || ''}`.toLowerCase();

/** Lower is better. */
function rank(i, ws) {
    let r = i.stock > 0 ? 0 : 1000;
    const title = String(i.title || i.name).toLowerCase();
    if (ws.length) {
        if (title.startsWith(ws[0])) r += 0;
        else if (new RegExp(`\\b${ws[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(title)) r += 10;
        else if (title.includes(ws[0])) r += 20;
        else r += 40; // found only in the brand, types or section
    }
    return r;
}

export function searchCatalog(items, q, brand = '') {
    const ws = words(q);
    const out = (items || []).filter(i => (!brand || i.manufacturer === brand) && ws.every(w => hay(i).includes(w)));
    return out
        .map(i => ({ i, r: rank(i, ws) }))
        .sort((a, b) => a.r - b.r || String(a.i.manufacturer).localeCompare(String(b.i.manufacturer)) || (a.i.order ?? 1e9) - (b.i.order ?? 1e9) || String(a.i.title || a.i.name).localeCompare(String(b.i.title || b.i.name), 'en', { numeric: true }))
        .map(x => x.i);
}

/** The brands in the catalogue, most products first, for the filter chips. */
export function brandsOf(items) {
    const n = new Map();
    for (const i of items || []) if (i.manufacturer) n.set(i.manufacturer, (n.get(i.manufacturer) || 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([brand, count]) => ({ brand, count }));
}
