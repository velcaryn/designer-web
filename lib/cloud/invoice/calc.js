/**
 * VelBiz Cloud - THE invoice arithmetic.
 *
 * One function turns invoice lines into every number an invoice prints or
 * posts: line amounts, discounts, taxable value, CGST / SGST / IGST, the rate
 * slabs, round off and the net amount. The form calls it to show the totals,
 * the server calls it again on save and ignores whatever totals the browser
 * sent, and the PDF and the ledger read what the server stored. So the screen,
 * the paper and the books can only ever disagree if this file is wrong, and
 * scripts/check-invoice-calc.mjs tests it.
 *
 * Rules, all in whole paise so nothing drifts:
 *   - gross       = qty x rate, rounded to the paisa
 *   - line disc   = gross x disc% , rounded
 *   - bill disc   = a % of the post-line-discount total, or a flat amount,
 *                   shared across the lines in proportion (largest remainder),
 *                   so the shares always add up to exactly the bill discount
 *   - taxable     = gross - line disc - bill disc share
 *   - CGST, SGST  = taxable x half the rate, each rounded on its own line, so
 *                   CGST always equals SGST and the slab totals are line sums
 *   - IGST        = taxable x rate, rounded
 *   - freight     = taxed at its own rate (default: the highest line rate)
 *   - net amount  = taxable + tax, rounded to the rupee; the difference is
 *                   the round off, which is stored, printed and posted
 *
 * Invariant (tested): taxableTotal + taxTotal + roundOff === grandTotal, to
 * the paisa, and every slab total is the sum of its lines.
 *
 * Pure: no imports, safe in the browser.
 */

const toPaise = (n) => Math.round((Number(n) || 0) * 100);
const toRupees = (p) => Math.round(p) / 100;
const clampPct = (n) => Math.min(100, Math.max(0, Number(n) || 0));
const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

/** GST state codes, for "Place of Supply: 33 - Tamil Nadu". */
export const GST_STATES = {
    '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh',
    '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh',
    '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
    '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal',
    '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat',
    '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
    '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
    '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
    '97': 'Other Territory',
};

const STATE_BY_NAME = Object.fromEntries(Object.entries(GST_STATES).map(([code, name]) => [name.toLowerCase(), code]));

/** The two-digit state code a GSTIN starts with, or null. */
export function gstinStateCode(gstin) {
    const s = String(gstin || '').trim().toUpperCase();
    if (!/^\d{2}[A-Z0-9]{13}$/.test(s)) return null;
    return GST_STATES[s.slice(0, 2)] ? s.slice(0, 2) : null;
}

/** A state code from a state name ("Tamil Nadu") or a code ("33"), or null. */
export function stateCodeOf(value) {
    const s = String(value || '').trim();
    if (!s) return null;
    if (/^\d{1,2}$/.test(s)) { const c = s.padStart(2, '0'); return GST_STATES[c] ? c : null; }
    return STATE_BY_NAME[s.toLowerCase()] || null;
}

export function placeOfSupplyLabel(code) {
    return code && GST_STATES[code] ? `${code} - ${GST_STATES[code]}` : '';
}

/**
 * Intra-state (CGST + SGST) or inter-state (IGST), decided by where the
 * goods go, not by a checkbox. The buyer's GSTIN settles it; failing that, a
 * place of supply the user picked; failing that, the seller's own state
 * (an unregistered local customer). Returns { interState, placeOfSupply }.
 */
export function resolveSupply({ sellerGstin, sellerState, buyerGstin, placeOfSupply, fallbackInterState = false }) {
    const sellerCode = gstinStateCode(sellerGstin) || stateCodeOf(sellerState);
    const buyerCode = gstinStateCode(buyerGstin) || stateCodeOf(placeOfSupply);
    if (sellerCode && buyerCode) return { interState: sellerCode !== buyerCode, placeOfSupply: buyerCode };
    if (sellerCode && !buyerCode) return { interState: !!fallbackInterState, placeOfSupply: fallbackInterState ? null : sellerCode };
    return { interState: !!fallbackInterState, placeOfSupply: buyerCode || null };
}

/**
 * Shares `totalPaise` across `weights` in proportion, by largest remainder,
 * so the shares are whole paise and add up to exactly the total.
 */
export function allocateProportionally(totalPaise, weights) {
    const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
    if (!totalPaise || !sum) return weights.map(() => 0);
    const raw = weights.map(w => (Math.max(0, w) * totalPaise) / sum);
    const floors = raw.map(Math.floor);
    let left = totalPaise - floors.reduce((s, f) => s + f, 0);
    const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (const { i } of order) { if (left <= 0) break; floors[i] += 1; left -= 1; }
    return floors;
}

function taxOn(taxablePaise, rate, interState) {
    const r = Math.max(0, num(rate));
    if (!r || taxablePaise <= 0) return { cgst: 0, sgst: 0, igst: 0 };
    if (interState) return { cgst: 0, sgst: 0, igst: Math.round((taxablePaise * r) / 100) };
    const half = Math.round((taxablePaise * r) / 200);
    return { cgst: half, sgst: half, igst: 0 };
}

/**
 * computeInvoice({ lines, billDiscount, freight, interState, roundOff })
 *
 *   lines[]:      { qty, rate (or unitPrice), discountPct, taxRate, ...anything }
 *   billDiscount: { type: 'percent' | 'flat', value }
 *   freight:      { amount, taxRate } - taxRate omitted means the highest line rate
 *   roundOff:     round the net amount to the rupee (default true)
 *
 * Returns { lines, totals, slabs }, every amount in rupees with two decimals.
 * Each returned line keeps the input fields and adds grossAmount,
 * lineDiscountAmount, billDiscountAmount, taxableValue, cgst, sgst, igst,
 * taxAmount, lineTotal and totalPrice (= gross less line discount, the
 * "Amount" an invoice prints against the line).
 */
export function computeInvoice({ lines = [], billDiscount = {}, freight = {}, interState = false, roundOff = true } = {}) {
    const work = (lines || []).map(line => {
        const qty = num(line.qty);
        const rate = num(line.rate ?? line.unitPrice);
        const gross = Math.round(qty * rate * 100);
        const lineDisc = Math.round((gross * clampPct(line.discountPct)) / 100);
        return { line, qty, rate, gross, lineDisc, afterLine: gross - lineDisc, taxRate: Math.max(0, num(line.taxRate)) };
    });

    const afterLineTotal = work.reduce((s, w) => s + w.afterLine, 0);
    const billType = billDiscount?.type === 'flat' ? 'flat' : 'percent';
    let billDiscPaise = billType === 'flat'
        ? toPaise(billDiscount?.value)
        : Math.round((afterLineTotal * clampPct(billDiscount?.value)) / 100);
    billDiscPaise = Math.min(Math.max(0, billDiscPaise), afterLineTotal);
    const shares = allocateProportionally(billDiscPaise, work.map(w => w.afterLine));

    // Taxable value per line, then the freight as one more taxable "line".
    const taxables = work.map((w, i) => w.afterLine - shares[i]);
    const freightPaise = Math.max(0, toPaise(freight?.amount));
    const highestRate = work.reduce((m, w) => Math.max(m, w.taxRate), 0);
    const freightRate = freight?.taxRate === undefined || freight?.taxRate === null || freight?.taxRate === ''
        ? highestRate
        : Math.max(0, num(freight.taxRate));
    const members = work.map((w, i) => ({ rate: w.taxRate, taxable: taxables[i] }));
    if (freightPaise > 0) members.push({ rate: freightRate, taxable: freightPaise, freight: true });

    /*
     * Tax is worked out once per rate, on that rate's total taxable value -
     * the way the GST portal checks a return - and then shared back across
     * the lines in proportion, so each line shows its part and the parts
     * add up to the rate total exactly. Rounding every line on its own
     * instead drifts: three 5% lines of 625, 585 and 1400 give 65.26 CGST
     * line by line, where the portal (and the supplier's own bill) say 65.25.
     */
    const byRate = new Map();
    members.forEach((m, idx) => {
        const key = String(m.rate);
        if (!byRate.has(key)) byRate.set(key, { rate: m.rate, idx: [] });
        byRate.get(key).idx.push(idx);
    });
    const memberTax = members.map(() => ({ cgst: 0, sgst: 0, igst: 0 }));
    const slabList = [];
    for (const { rate, idx } of byRate.values()) {
        const slabTaxable = idx.reduce((s, i) => s + members[i].taxable, 0);
        const t = taxOn(slabTaxable, rate, interState);
        // Each line's own tax first (taxable x rate, rounded), so a reader
        // checking 375.00 x 5% sees 18.75. Any paisa by which those differ
        // from the rate total goes to the line whose rounding produced it:
        // within the state CGST and SGST are each rounded once per rate, so
        // 2,485.00 at 5% is 62.13 + 62.13 = 124.26, and the extra paisa
        // belongs to the 325.00 line (8.125 + 8.125 rounds to 8.13 + 8.13),
        // not to the 1,500.00 line, which would then print 75.01 for 75.00.
        const slabTax = t.cgst + t.sgst + t.igst;
        const rateNum = Math.max(0, num(rate));
        const own = idx.map(i => Math.round((members[i].taxable * rateNum) / 100));
        let residual = slabTax - own.reduce((a, b) => a + b, 0);
        const pressure = idx.map((i, k) => {
            const exact = (members[i].taxable * rateNum) / 100;
            return interState ? exact - own[k] : 2 * Math.round(exact / 2) - own[k];
        });
        const bySize = idx.map((i, k) => ({ k, w: members[i].taxable, p: pressure[k] }))
            .sort((a, b) => (residual >= 0 ? b.p - a.p : a.p - b.p) || b.w - a.w || a.k - b.k);
        for (let step = 0; residual !== 0 && step < bySize.length * 4; step++) {
            const { k } = bySize[step % bySize.length];
            if (residual < 0 && own[k] <= 0) continue;
            own[k] += residual > 0 ? 1 : -1;
            residual += residual > 0 ? -1 : 1;
        }
        // CGST is shared in proportion to each line's tax; SGST is the rest of
        // the line's tax, so both columns add up to their rate totals.
        const c = interState ? own.map(() => 0) : allocateProportionally(t.cgst, own);
        idx.forEach((i, k) => {
            memberTax[i] = interState
                ? { cgst: 0, sgst: 0, igst: own[k] }
                : { cgst: c[k], sgst: own[k] - c[k], igst: 0 };
        });
        slabList.push({ rate, taxable: slabTaxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst, tax: t.cgst + t.sgst + t.igst });
    }

    let gross = 0, lineDiscTotal = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0;
    const outLines = work.map((w, i) => {
        const taxableValue = taxables[i];
        const t = memberTax[i];
        const tax = t.cgst + t.sgst + t.igst;
        gross += w.gross; lineDiscTotal += w.lineDisc;
        return {
            ...w.line,
            grossAmount: toRupees(w.gross),
            lineDiscountAmount: toRupees(w.lineDisc),
            billDiscountAmount: toRupees(shares[i]),
            taxableValue: toRupees(taxableValue),
            cgst: toRupees(t.cgst),
            sgst: toRupees(t.sgst),
            igst: toRupees(t.igst),
            taxAmount: toRupees(tax),
            lineTotal: toRupees(taxableValue + tax),
            totalPrice: toRupees(w.afterLine),
        };
    });
    for (const s of slabList) { taxable += s.taxable; cgst += s.cgst; sgst += s.sgst; igst += s.igst; }
    const freightTaxPaise = freightPaise > 0 ? (() => { const t = memberTax[members.length - 1]; return t.cgst + t.sgst + t.igst; })() : 0;

    const taxTotal = cgst + sgst + igst;
    const exact = taxable + taxTotal;
    const grand = roundOff ? Math.round(exact / 100) * 100 : exact;

    return {
        lines: outLines,
        totals: {
            grossTotal: toRupees(gross),
            lineDiscountTotal: toRupees(lineDiscTotal),
            subtotal: toRupees(afterLineTotal),
            billDiscountType: billType,
            billDiscountValue: num(billDiscount?.value),
            billDiscountAmount: toRupees(billDiscPaise),
            freightAmount: toRupees(freightPaise),
            freightTaxRate: freightPaise > 0 ? freightRate : 0,
            freightTax: toRupees(freightTaxPaise),
            taxableTotal: toRupees(taxable),
            cgstTotal: toRupees(cgst),
            sgstTotal: toRupees(sgst),
            igstTotal: toRupees(igst),
            taxTotal: toRupees(taxTotal),
            roundOff: toRupees(grand - exact),
            grandTotal: toRupees(grand),
            interState: !!interState,
            totalQty: work.reduce((s, w) => s + w.qty, 0),
            totalFreeQty: (lines || []).reduce((s, l) => s + Math.max(0, num(l.freeQty)), 0),
        },
        slabs: slabList
            .sort((a, b) => a.rate - b.rate)
            .map(s => ({ rate: s.rate, taxable: toRupees(s.taxable), cgst: toRupees(s.cgst), sgst: toRupees(s.sgst), igst: toRupees(s.igst), tax: toRupees(s.tax) })),
    };
}

/** The Indian financial year a date falls in, as "26-27". */
export function financialYearLabel(date = new Date()) {
    // Read in Indian time: the server runs in UTC, and an invoice raised at
    // 1 am on 1 April IST is still 31 March in UTC.
    const d = new Date(new Date(date).getTime() + 330 * 60 * 1000);
    const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
    return `${String(y % 100).padStart(2, '0')}-${String((y + 1) % 100).padStart(2, '0')}`;
}
