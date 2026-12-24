/**
 * The wholesale invoice: compact, batch-aware, built for A5 landscape and
 * equally at home on A4.
 *
 * One page carries what a drug or surgical wholesaler's customer checks: the
 * seller's and buyer's drug licences, each line's manufacturer, pack, batch,
 * expiry and MRP, GST rate and amount, a rate-wise GST summary, bank details
 * and the net amount in words. Columns that would print empty (no free
 * quantity, no line discount, no MRP) are left out.
 *
 * Every figure printed here was stored by the server from
 * lib/cloud/invoice/calc.js; nothing is recomputed at print time, so the
 * paper always matches the books.
 */
import { esc, qrSvg, upiPayUri, numberToWordsTitleCase } from '../pdfUtils.js';
import { formatExpiry } from '../cloud/inventory/batches.js';
import { PAPER_SIZES, bankLines } from '../cloud/invoice/settings.js';
import { computeInvoice } from '../cloud/invoice/calc.js';
import { RUPEE_FAMILY, RUPEE_FONT_FACE } from './rupeeFont.js';

const n2 = (v) => (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = (v) => { const n = Number(v) || 0; return Number.isInteger(n) ? String(n) : n.toLocaleString('en-IN', { maximumFractionDigits: 3 }); };
const pctFmt = (v) => { const n = Number(v) || 0; return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); };

function dateIn(value) {
    const d = value ? new Date(value) : new Date();
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function safeColor(hex) {
    return /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? hex : '#482683';
}

/*
 * Printed in black and white, a colour becomes its own lightness. A light
 * brand colour (yellow, sky blue) used for text or rules would turn pale
 * grey and the page would read as faded. So every place the brand colour
 * inks text or a rule uses `printInk`: the same hue, darkened only as far
 * as it takes to reach 7:1 against white, which prints as a solid near-black.
 * A colour already that dark (Velcaryn's purple) comes back unchanged.
 */
const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function printInk(hex) {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    let k = 1;
    const at = (f) => rgb.map(c => Math.round(c * f));
    while (k > 0 && 1.05 / (luminance(at(k)) + 0.05) < 7) k -= 0.02;
    return '#' + at(Math.max(k, 0)).map(c => c.toString(16).padStart(2, '0')).join('');
}

/*
 * The page is drawn on a grid of whole pixels (1px is 1/96 inch, 0.26 mm).
 *
 * Chromium lays a printed page out in whole pixels but cuts it at the exact
 * printable width. A4 less its margins came to 718.14px, was laid out as 719
 * and cut at 718.14, so every box as wide as the page lost 86% of its right
 * border on paper. So the sheet has a width of its own: a whole number that
 * always fits inside the cut and leaves the same margin on both sides. Every
 * height, gap and column is a whole number too, so no edge is ever rounded
 * and no two lines come out different.
 *
 * Lines come in two weights: 1px for a frame or a main rule, and a fine line
 * of half a pixel, solid black, because a pale grey line breaks up into dots
 * on a black-and-white laser and a thin black one does not. A fine line is an
 * inset shadow, the only way Chromium prints less than a whole pixel. Its
 * -8px spread keeps the shadow's other three edges well outside the box:
 * level with it, they show as stray hairlines down the sides.
 *
 * Every line is one stroke from end to end. A row draws its own line and tint
 * across the whole table, rather than each cell a piece of it, because the
 * joins between pieces show at some zooms. A tinted row also draws the line
 * above itself, on top of its tint, or the tint would cover half of it. And
 * lines that meet a frame stop inside it, so none can stick out past it.
 *
 * A colour prints on a black-and-white laser as dots, and in small text the
 * dots show. So --rule, the brand colour taken most of the way to black, also
 * inks the net amount and the small labels, and prints solid. The brand colour
 * itself is kept for the company name and the title, which are large.
 *
 * scripts/check-print.mjs prints real pages and measures all of this.
 */
const GRID = {
    A4: {
        margin: '34px 38px', width: 717, side: 280, space: 8, text: 9, line: 12,
        logo: [113, 68], name: [15, 17], tag: 8.6, title: [12, 16], bill: [7.6, 10], tagWidth: 50, small: [7.2, 10], party: [11, 15],
        th: [7.8, 10], columns: 17, product: 170, gstFirst: 60, net: [16, 22, 8.6],
        payUpi: 264, payBank: 197, sign: 174, code: 91, terms: [8.4, 12, 14], signHeight: 106, signature: 42, verify: 49, made: 7,
    },
    A5L: {
        margin: '23px 26px', width: 741, side: 242, space: 6, text: 7.6, line: 10,
        logo: [91, 53], name: [12.5, 14], tag: 7.4, title: [10.5, 14], bill: [6.8, 8], tagWidth: 45, small: [6.4, 9], party: [9.4, 13],
        th: [6.8, 9], columns: 21, product: 113, gstFirst: 62, net: [14, 19, 7.6],
        payUpi: 249, payBank: 189, sign: 174, code: 79, terms: [7.1, 10, 12], signHeight: 91, signature: 34, verify: 42, made: 6.2,
    },
};

/** Lines and totals as stored; a pre-calcVersion document is priced once, for display only. */
function figures(doc) {
    if (doc.calcVersion >= 2 && Array.isArray(doc.taxSlabs)) {
        return { lines: doc.lineItems || [], slabs: doc.taxSlabs, t: doc };
    }
    const priced = computeInvoice({
        lines: doc.lineItems || [],
        billDiscount: { type: 'percent', value: doc.discountRate || 0 },
        interState: doc.taxType === 'IGST',
    });
    return { lines: priced.lines, slabs: priced.slabs, t: { ...doc, ...priced.totals, grandTotal: doc.grandTotal ?? priced.totals.grandTotal } };
}

function amountInWords(total) {
    const rupees = Math.floor(Math.abs(Number(total) || 0));
    const paise = Math.round((Math.abs(Number(total) || 0) - rupees) * 100);
    // numberToWords ends in "rupees only"; this builds the sentence itself.
    const bare = (x) => numberToWordsTitleCase(x).replace(/\s*rupees only\s*$/i, '').replace(/\s+/g, ' ').replace(/\bAnd\b/g, 'and').trim();
    return `Rupees ${rupees ? bare(rupees) : 'Zero'}${paise ? ` and ${bare(paise)} Paise` : ''} Only`;
}

export function buildWholesaleHTML(doc, viewUrl = null) {
    const brandColor = safeColor(doc.brandColor);
    const accent = printInk(brandColor);
    const paper = PAPER_SIZES[doc.paperSize] || PAPER_SIZES.A4;
    const g = GRID[doc.paperSize] || GRID.A4;
    const { lines, slabs, t } = figures(doc);
    const cols = doc.columns || {};
    const seller = doc.sellerInfo || {};
    const customer = doc.customer || {};
    const isInvoice = (doc.docType || 'Invoice') === 'Invoice';
    const inter = !!(t.interState ?? doc.taxType === 'IGST');

    const has = (fn) => lines.some(fn);
    const show = {
        mfr: has(l => l.manufacturer),
        pack: has(l => l.pack),
        batch: has(l => l.batchNo || (l.batches || []).length),
        exp: has(l => l.expiryDate || (l.batches || []).some(b => b.expiryDate)),
        free: cols.freeQty !== false && has(l => Number(l.freeQty) > 0),
        mrp: cols.mrp !== false && has(l => Number(l.mrp) > 0),
        disc: has(l => Number(l.discountPct) > 0),
        unit: has(l => l.unit),
    };

    const tags = [doc.companyTag1, doc.companyTag2, doc.companyTag3].filter(Boolean);
    const contactBits = [seller.phone && `Ph ${seller.phone}`, seller.email].filter(Boolean).join('  |  ');

    const metaRows = [
        [isInvoice ? 'Invoice No' : 'Quotation No', doc.docNumber || 'DRAFT'],
        ['Date', dateIn(doc.issuedAt || doc.createdAt)],
        isInvoice && doc.billType ? ['Bill Type', `${doc.billType} Bill`] : null,
        doc.placeOfSupplyLabel ? ['Place of Supply', doc.placeOfSupplyLabel] : null,
        doc.dueDate ? ['Due Date', dateIn(doc.dueDate)] : null,
        doc.orderReferences?.buyersOrderNo ? ['Order No', doc.orderReferences.buyersOrderNo] : null,
        doc.orderReferences?.despatchedThrough ? ['Despatch', doc.orderReferences.despatchedThrough] : null,
        doc.orderReferences?.eWayBillNo ? ['e-Way Bill', doc.orderReferences.eWayBillNo] : null,
    ].filter(Boolean);

    const head = [
        ['#', 'l num'],
        ['Product', 'l prod'],
        show.mfr ? ['Mfr', 'l'] : null,
        show.pack ? ['Pack', 'c'] : null,
        ['HSN', 'c hsn'],
        show.batch ? ['Batch', 'l'] : null,
        show.exp ? ['Exp', 'c'] : null,
        show.mrp ? ['MRP', 'r'] : null,
        // The figure and its unit are a column each under one heading, so the
        // figures line up whatever the unit: 10 Box over 100 Pcs.
        ['Qty', 'r', show.unit ? 2 : 1],
        show.free ? ['Free', 'r'] : null,
        ['Rate', 'r'],
        show.disc ? ['Disc%', 'r'] : null,
        ['GST%', 'r'],
        ['GST Amt', 'r'],
        ['Taxable', 'r strong'],
    ].filter(Boolean);

    // Every column has the same gap to the next: wide when there are few
    // columns, closing up as more are on, so the table always fits.
    const gap = Math.min(8, Math.max(3, g.columns - head.length));

    const rowsHTML = lines.map((l, i) => {
        const batchNo = l.batchNo || (l.batches || []).map(b => b.batchNo).filter(Boolean).join(', ');
        const exp = l.expiryDate ? formatExpiry(l.expiryDate) : (l.batches || []).map(b => formatExpiry(b.expiryDate)).filter(Boolean).join(', ');
        const cells = [
            [String(i + 1), 'l num'],
            [`<div class="pn">${esc(l.product)}</div>${l.description ? `<div class="pd">${esc(l.description)}</div>` : ''}`, 'l prod'],
            show.mfr ? [esc(l.manufacturer || ''), 'l'] : null,
            show.pack ? [esc(l.pack || ''), 'c'] : null,
            [esc(l.hsnCode || ''), 'c hsn'],
            show.batch ? [esc(batchNo || ''), 'l batch'] : null,
            show.exp ? [esc(exp || ''), 'c'] : null,
            show.mrp ? [Number(l.mrp) > 0 ? n2(l.mrp) : '', 'r'] : null,
            [qtyFmt(l.qty), 'r fig'],
            show.unit ? [`<span class="u">${esc(l.unit || '')}</span>`, 'l unit'] : null,
            show.free ? [Number(l.freeQty) > 0 ? qtyFmt(l.freeQty) : '', 'r'] : null,
            [n2(l.unitPrice), 'r'],
            show.disc ? [Number(l.discountPct) > 0 ? pctFmt(l.discountPct) : '', 'r'] : null,
            [pctFmt(l.taxRate), 'r'],
            [n2(l.taxAmount), 'r'],
            [n2(l.taxableValue ?? l.totalPrice), 'r strong'],
        ].filter(Boolean);
        return `<tr>${cells.map(([v, cls]) => `<td class="${cls}">${v}</td>`).join('')}</tr>`;
    }).join('');

    // Footer row of the item table: quantity, GST and taxable totals.
    // Quantities are summed per unit, since 500 Pcs and 2 Box are not 502
    // of anything; with one unit (or none) it is a single figure.
    const qtyCol = head.findIndex(h => h[0] === 'Qty');
    const perUnit = (field) => {
        const sums = new Map();
        for (const l of lines) {
            const q = Number(l[field]) || 0;
            if (!q) continue;
            const u = String(l.unit || '').trim();
            sums.set(u, (sums.get(u) || 0) + q);
        }
        if (!sums.size) return '';
        return [...sums].map(([u, q]) => `${qtyFmt(q)}${u ? `<span class="u">${esc(u)}</span>` : ''}`).join('<span class="dot"> · </span>');
    };
    // The lines show free quantities without a unit. So does their total, unless they are of different units.
    const freeSum = () => (new Set(lines.filter(l => Number(l.freeQty)).map(l => String(l.unit || '').trim())).size > 1
        ? perUnit('freeQty') : qtyFmt(lines.reduce((sum, l) => sum + (Number(l.freeQty) || 0), 0)));
    const footCells = head.map((h, i) => {
        if (i === 0) return `<td class="l" colspan="1"></td>`;
        if (h[0] === 'Product') return `<td class="l tl">${lines.length} item${lines.length === 1 ? '' : 's'}</td>`;
        if (i === qtyCol) return `<td class="r sum" colspan="${h[2]}"><span>${perUnit('qty') || '0'}</span></td>`;
        if (h[0] === 'Free') return `<td class="r">${freeSum()}</td>`;
        if (h[0] === 'GST Amt') return `<td class="r">${n2(lines.reduce((s, l) => s + (Number(l.taxAmount) || 0), 0))}</td>`;
        if (h[0] === 'Taxable') return `<td class="r strong">${n2(lines.reduce((s, l) => s + (Number(l.taxableValue ?? l.totalPrice) || 0), 0))}</td>`;
        return '<td></td>';
    }).join('');

    const gstRows = slabs.filter(s => s.taxable > 0 || s.tax > 0).map(s => inter
        ? `<tr><td>${pctFmt(s.rate)}%</td><td class="r">${n2(s.taxable)}</td><td class="r">${n2(s.igst)}</td><td class="r strong">${n2(s.tax)}</td></tr>`
        : `<tr><td>${pctFmt(s.rate)}%</td><td class="r">${n2(s.taxable)}</td><td class="r">${n2(s.cgst)}</td><td class="r">${n2(s.sgst)}</td><td class="r strong">${n2(s.tax)}</td></tr>`).join('');

    const taxTotal = Number(t.taxAmount ?? t.taxTotal) || 0;
    const sumRows = [
        (Number(t.lineDiscountTotal) > 0 || Number(t.discountAmount) > 0 || Number(t.freightAmount) > 0)
            ? ['Gross amount', n2(t.grossTotal ?? t.subtotal)] : null,
        Number(t.lineDiscountTotal) > 0 ? ['Less: line discount', `- ${n2(t.lineDiscountTotal)}`] : null,
        Number(t.discountAmount) > 0 ? [`Less: bill discount${t.discountType === 'percent' && t.discountRate ? ` (${pctFmt(t.discountRate)}%)` : ''}`, `- ${n2(t.discountAmount)}`] : null,
        Number(t.freightAmount) > 0 ? ['Freight', n2(t.freightAmount)] : null,
        ['Taxable value', n2(t.totalTaxable ?? t.taxableTotal)],
        ...(inter
            ? [['IGST', n2(t.igstTotal ?? taxTotal)]]
            : [['CGST', n2(t.cgstTotal ?? taxTotal / 2)], ['SGST', n2(t.sgstTotal ?? taxTotal / 2)]]),
        Number(t.roundOff) ? ['Round off', `${Number(t.roundOff) > 0 ? '+' : '-'} ${n2(Math.abs(t.roundOff))}`] : null,
    ].filter(Boolean);

    const bank = bankLines(doc.bank);
    const buyerIds = [
        customer.gstin ? ['GSTIN', customer.gstin] : null,
        customer.drugLicenceNo ? ['D.L. No', customer.drugLicenceNo] : null,
        customer.registrationNo ? ['Regd No', customer.registrationNo] : null,
        customer.phone ? ['Phone', customer.phone] : null,
    ].filter(Boolean);
    const ship = doc.shippingAddress && doc.shippingAddress.sameAsBilling === false && (doc.shippingAddress.name || doc.shippingAddress.address)
        ? doc.shippingAddress : null;
    // An open quote (made in the field app with no customer) has no buyer at
    // all: it is the company's details, the items and the prices, so the
    // "Bill to" block is left out rather than printed empty.
    const hasParty = !!(customer.name || customer.company || customer.address || customer.gstin || ship);

    // Plain-text terms as typed; documents from before that keep their
    // structured key/value list.
    const termsText = (typeof doc.termsText === 'string' && doc.termsText.trim()
        ? doc.termsText.trim()
        : (doc.termsList || []).filter(x => x.key || x.value).map(x => (x.key ? `${x.key}: ${x.value}` : x.value)).join('\n'))
        .replace(/^\s*terms\s*(?:&|and)\s*conditions\s*:?\s*(?:\n|$)/i, '')
        .trim();
    const footerNote = doc.footerNote || '';
    // UPI: the payer's app opens with this invoice's net amount and number.
    const upi = isInvoice && doc.upi?.id && doc.status !== 'cancelled' ? doc.upi : null;
    const upiUri = upi ? upiPayUri({ id: upi.id, name: upi.name || seller.name || doc.businessName, amount: t.grandTotal, note: doc.docNumber || '' }) : '';
    const cancelled = doc.status === 'cancelled';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<title>${esc(doc.docNumber || 'Invoice')}</title>
<style>
  ${RUPEE_FONT_FACE}
  @page { size: ${paper.css}; margin: ${g.margin}; }
  :root { --accent: ${accent}; --rule: color-mix(in srgb, ${accent} 60%, #000); --tint: color-mix(in srgb, ${brandColor} 9%, #fff); --tint2: color-mix(in srgb, ${brandColor} 5%, #fff); --fine-top: inset 0 8.5px 0 -8px #000; --fine-bottom: inset 0 -8.5px 0 -8px #000; --fine-left: inset 8.5px 0 0 -8px #000; --rule-top: inset 0 9px 0 -8px var(--rule); --rule-bottom: inset 0 -9px 0 -8px var(--rule); --fill: inset 0 0 0 50px; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; }
  body { font-family: ${RUPEE_FAMILY}, 'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif; color: #000; font-size: ${g.text}px; line-height: ${g.line}px; font-variant-numeric: tabular-nums; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  @media print { .sheet { width: ${g.width}px; } }
  @media screen { body { padding: ${g.margin}; } .sheet { max-width: ${g.width}px; margin: 0 auto; } }

  .hd { display: grid; grid-template-columns: 1fr ${g.side}px; gap: 15px; align-items: stretch; padding-bottom: ${g.space}px; border-bottom: 1px solid var(--rule); }
  .seller { display: flex; gap: 11px; align-items: flex-start; min-width: 0; }
  .logo { flex: 0 0 auto; width: ${g.logo[0]}px; height: ${g.logo[1]}px; display: flex; align-items: center; }
  .logo img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
  .sname { font-size: ${g.name[0]}px; line-height: ${g.name[1]}px; font-weight: 800; letter-spacing: 0.2px; color: var(--accent); text-transform: uppercase; }
  .stag { font-size: ${g.tag}px; font-weight: 700; margin-top: 2px; }
  .saddr { margin-top: 3px; }
  .sids { margin-top: 3px; font-weight: 700; }
  .sids span + span::before { content: '  |  '; font-weight: 400; }

  .docbox { border: 1px solid var(--rule); border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; }
  .doctitle { background: var(--tint); color: var(--accent); border-bottom: 1px solid var(--rule); display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 5px 9px; }
  .doctitle b { font-size: ${g.title[0]}px; line-height: ${g.title[1]}px; font-weight: 800; letter-spacing: 1.4px; }
  /* Spaced capitals carry a space after the last letter: the padding takes it back, so the word sits in the middle. */
  .doctitle i { font-style: normal; font-size: ${g.bill[0]}px; line-height: ${g.bill[1]}px; font-weight: 800; letter-spacing: 0.8px; color: var(--rule); background: #fff; border: 1px solid var(--rule); border-radius: 4px; min-width: ${g.tagWidth}px; padding: 1px 4.2px 1px 5px; text-align: center; }
  .doctitle i.void { min-width: ${g.tagWidth + 18}px; color: #b42318; border-color: #b42318; }
  .meta { display: grid; grid-template-columns: auto 1fr; column-gap: 9px; row-gap: 2px; padding: 6px 9px; }
  .meta dd { font-weight: 700; text-align: right; }

  .parties { display: grid; grid-template-columns: ${ship ? '1fr 1fr' : '1fr'}; gap: 15px; padding: ${g.space}px 0; box-shadow: var(--fine-bottom); }
  .party h4, .blk h4 { font-size: ${g.small[0]}px; line-height: ${g.small[1]}px; letter-spacing: 1px; text-transform: uppercase; font-weight: 700; margin-bottom: 2px; }
  .party .pname { font-size: ${g.party[0]}px; line-height: ${g.party[1]}px; font-weight: 800; }
  .ids { display: flex; flex-wrap: wrap; gap: 2px 15px; margin-top: 3px; }
  .ids b { font-weight: 600; margin-right: 4px; }

  table { border-collapse: separate; border-spacing: 0; width: 100%; }
  table.items { margin-top: ${g.space}px; }
  table.items thead { display: table-header-group; }
  table.items tfoot { display: table-row-group; }
  table.items thead tr { box-shadow: var(--rule-top), var(--rule-bottom), var(--fill) var(--tint); }
  table.items tbody tr { box-shadow: var(--fine-bottom); }
  table.items tbody tr:last-child { box-shadow: none; }
  table.items tfoot tr { box-shadow: var(--fine-top), var(--rule-bottom), var(--fill) var(--tint2); }
  table.items tr { page-break-inside: avoid; break-inside: avoid; }
  /* The totals never start a page alone: the last item goes with them. */
  table.items tfoot, table.items tfoot tr { page-break-before: avoid; break-before: avoid; }
  table.items th { font-weight: 800; font-size: ${g.th[0]}px; line-height: ${g.th[1]}px; text-transform: uppercase; letter-spacing: 0.3px; padding: 5px ${gap}px; white-space: nowrap; }
  /* Every cell of a line sits on one baseline, whatever is in it. A line of
     text has more room above its capitals than below them, so 3px over it
     and 4px under it leave the same white on both sides. */
  table.items td { padding: 3px ${gap}px 4px; vertical-align: baseline; }
  table.items tfoot td { padding-bottom: 5px; font-weight: 700; }
  .c { text-align: center; } .r { text-align: right; white-space: nowrap; } .l { text-align: left; }
  /* Figures take the width they need; what is left over goes to the words. */
  .num, .hsn, .r, .unit { width: 1px; }
  .prod { min-width: ${head.length > 12 ? 60 : g.product}px; }
  /* The outer columns keep the inset of the boxes (a 1px frame and 9px), so
     every figure on the page ends on one line. Spaced capitals carry a space
     after the last letter: the heading takes it back. */
  table.items tr > :first-child { padding-left: 10px; } table.items tr > :last-child { padding-right: 10px; }
  table.items th.r { padding-right: ${gap - 0.3}px; } table.items th.r:last-child { padding-right: 9.7px; }
  .pn { font-weight: 700; }
  .pd { font-size: 0.92em; }
  .batch { letter-spacing: 0.2px; }
  .u { font-size: 0.85em; line-height: 0; font-weight: 400; }
  table.items td.fig { padding-right: 0; } table.items td.unit { padding-left: 3px; white-space: nowrap; }
  /* The sum of quantities can be long (4 Pcs, 1 Nos). It runs out over the empty cells before it, not into a wider column. */
  .sum { position: relative; } .sum .u { margin-left: 3px; } .sum > span { position: absolute; right: ${gap}px; bottom: 5px; }
  .strong { font-weight: 700; }
  .tl { font-weight: 600; }

  .foot { display: grid; grid-template-columns: 1fr ${g.side}px; gap: 15px; margin-top: ${g.space}px; page-break-inside: avoid; break-inside: avoid; align-items: start; }
  .left { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  /* The GST summary: rows draw the level lines, the overlay the uprights. */
  .gstbox { position: relative; border: 1px solid var(--rule); border-radius: 8px; overflow: hidden; }
  table.gst { table-layout: fixed; }
  table.gst thead tr { box-shadow: var(--fine-bottom), var(--fill) var(--tint); }
  table.gst tbody tr { box-shadow: var(--fine-bottom); }
  table.gst th, table.gst td { padding: 3px 5px; text-align: right; white-space: nowrap; }
  table.gst th { font-weight: 700; font-size: 0.92em; }
  table.gst th:first-child, table.gst td:first-child { width: ${g.gstFirst}px; padding-left: 9px; text-align: left; }
  table.gst th:last-child, table.gst td:last-child { padding-right: 9px; }
  table.gst tfoot td { font-weight: 700; }
  .uprights { position: absolute; inset: 0; display: grid; grid-template-columns: ${g.gstFirst}px; grid-auto-columns: 1fr; grid-auto-flow: column; }
  .uprights i + i { box-shadow: var(--fine-left); }
  .words { font-weight: 700; }
  .words span { font-weight: 400; }
  .note { white-space: pre-line; }

  .totals { border: 1px solid var(--rule); border-radius: 8px; overflow: hidden; }
  .totals dl { padding: 5px 9px; }
  .totals .row { display: flex; justify-content: space-between; gap: 8px; padding: 1px 0; }
  .totals dd { text-align: right; font-weight: 600; white-space: nowrap; }
  .totals .sep { margin-top: 2px; padding-top: 3px; box-shadow: var(--fine-top); }
  .net { background: var(--tint); color: var(--rule); border-top: 1px solid var(--rule); display: flex; justify-content: space-between; align-items: baseline; height: ${g.net[1] + 13}px; padding: 6px 9px; }
  .net span { font-size: ${g.net[2]}px; line-height: ${g.net[1]}px; letter-spacing: 1px; text-transform: uppercase; font-weight: 800; color: #000; }
  .net b { font-size: ${g.net[0]}px; line-height: ${g.net[1]}px; font-weight: 800; letter-spacing: 0.2px; }

  /* The closing band: how to pay, the terms, and who signs. It and the line
     under it move to a new page together, never that line alone. */
  .close { page-break-inside: avoid; break-inside: avoid; }
  .band { display: grid; grid-template-columns: ${upi ? g.payUpi : g.payBank}px 1fr ${g.sign}px; margin-top: ${g.space}px; border: 1px solid var(--rule); border-radius: 8px; }
  .band > div { padding: ${g.space - 1}px 9px; min-width: 0; }
  .band > div + div { box-shadow: var(--fine-left); }
  .pay { display: flex; gap: 9px; align-items: flex-start; }
  .pay .code { flex: 0 0 auto; text-align: center; }
  .pay .code svg { width: ${g.code}px !important; height: ${g.code}px !important; }
  .pay .scan { font-size: 0.9em; line-height: ${g.line - 1}px; font-weight: 700; color: var(--rule); margin-top: 1px; }
  .pay .scan b { display: block; color: #000; font-size: 1.08em; }
  .pay .ways { min-width: 0; display: flex; flex-direction: column; gap: 5px; }
  .pay .upi { font-weight: 700; word-break: break-all; }
  .pay .upi small { display: block; font-size: 0.86em; font-weight: 600; letter-spacing: 0.6px; text-transform: uppercase; }
  .terms { font-size: ${g.terms[0]}px; line-height: ${g.terms[1]}px; }
  .terms p { min-height: ${g.terms[1]}px; }
  /* A numbered clause wraps under its own text, not under the number. */
  .terms p.n { display: grid; grid-template-columns: ${g.terms[2]}px 1fr; }
  .signbox { display: flex; flex-direction: column; justify-content: space-between; min-height: ${g.signHeight}px; }
  .signbox .for { font-weight: 700; text-align: right; }
  .signbox .sig img { max-height: ${g.signature}px; display: block; margin-left: auto; }
  .signbox .bottom { display: flex; justify-content: space-between; align-items: last baseline; gap: 8px; }
  .signbox .auth { text-align: right; }
  .verify { text-align: center; font-size: 0.8em; line-height: ${g.line - 2}px; }
  .verify svg { width: ${g.verify}px !important; height: ${g.verify}px !important; }

  .made { margin-top: 4px; text-align: center; font-size: ${g.made}px; line-height: 8px; letter-spacing: 0.3px; }
  /* Outlined, not filled, so every figure under it still reads, in colour
     and in black and white. */
  .stamp { position: fixed; top: 42%; left: 50%; z-index: 5; pointer-events: none; transform: translate(-50%, -50%) rotate(-18deg); font-size: 64px; line-height: 1.35; font-weight: 900; letter-spacing: 8px; color: transparent; -webkit-text-stroke: 1.6px rgba(180, 35, 24, 0.7); border: 3px solid rgba(180, 35, 24, 0.55); padding: 8px 30px; border-radius: 15px; }
</style>
</head>
<body>
<div class="sheet">
  ${cancelled ? '<div class="stamp">CANCELLED</div>' : ''}
  <header class="hd">
    <div class="seller">
      ${doc.brandLogo ? `<div class="logo"><img src="${doc.brandLogo}" alt=""/></div>` : ''}
      <div style="min-width:0">
        <div class="sname">${esc(seller.name || doc.businessName || '')}</div>
        ${tags.map(tg => `<div class="stag">${esc(tg)}</div>`).join('')}
        <div class="saddr">${esc(seller.address || '').replace(/\\n|\n/g, '<br/>')}${contactBits ? `<br/>${esc(contactBits)}` : ''}</div>
        <div class="sids">${seller.gstin ? `<span>GSTIN ${esc(seller.gstin)}</span>` : ''}${(doc.sellerCustomFields || []).filter(f => f.label && f.value).map(f => `<span>${esc(f.label)} ${esc(f.value)}</span>`).join('')}</div>
      </div>
    </div>
    <div class="docbox">
      <div class="doctitle"><b>${isInvoice ? 'TAX INVOICE' : 'QUOTATION'}</b>${cancelled ? '<i class="void">CANCELLED</i>' : (isInvoice && doc.billType ? `<i>${esc(String(doc.billType).toUpperCase())}</i>` : '')}</div>
      <dl class="meta">${metaRows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    </div>
  </header>

  ${hasParty ? `<section class="parties">
    <div class="party">
      <h4>Bill to</h4>
      <div class="pname">${esc(customer.company && customer.company !== customer.name ? customer.company : customer.name || '')}</div>
      ${customer.company && customer.company !== customer.name && customer.name ? `<div class="paddr">${esc(customer.name)}</div>` : ''}
      <div class="paddr">${esc(customer.address || '')}</div>
      <div class="ids">${buyerIds.map(([k, v]) => `<span><b>${esc(k)}</b>${esc(v)}</span>`).join('')}</div>
    </div>
    ${ship ? `<div class="party"><h4>Ship to</h4><div class="pname">${esc(ship.name || customer.name || '')}</div><div class="paddr">${esc(ship.address || '')}</div>${ship.gstin ? `<div class="ids"><span><b>GSTIN</b>${esc(ship.gstin)}</span></div>` : ''}</div>` : ''}
  </section>` : ''}

  <table class="items">
    <thead><tr>${head.map(([label, cls, span]) => `<th class="${cls}"${span > 1 ? ` colspan="${span}"` : ''}>${esc(label)}</th>`).join('')}</tr></thead>
    <tbody>${rowsHTML}</tbody>
    <tfoot><tr>${footCells}</tr></tfoot>
  </table>

  <section class="foot">
    <div class="left">
      ${slabs.length ? `<div class="gstbox"><table class="gst">
        <thead><tr><th>GST</th><th>Taxable</th>${inter ? '<th>IGST</th>' : '<th>CGST</th><th>SGST</th>'}<th>Total tax</th></tr></thead>
        <tbody>${gstRows}</tbody>
        <tfoot><tr><td>Total</td><td class="r">${n2(t.totalTaxable ?? t.taxableTotal)}</td>${inter ? `<td class="r">${n2(t.igstTotal)}</td>` : `<td class="r">${n2(t.cgstTotal)}</td><td class="r">${n2(t.sgstTotal)}</td>`}<td class="r">${n2(taxTotal)}</td></tr></tfoot>
      </table><div class="uprights" aria-hidden="true">${'<i></i>'.repeat(inter ? 4 : 5)}</div></div>` : ''}
      <div class="words"><span>Amount in words:</span> ${esc(amountInWords(t.grandTotal))}</div>
      ${doc.notes ? `<div class="blk"><h4>Notes</h4><p class="note">${esc(doc.notes)}</p></div>` : ''}
      ${footerNote ? `<p class="note">${esc(footerNote)}</p>` : ''}
    </div>
    <div class="totals">
      <dl>${sumRows.map(([k, v], i) => { const sep = k === 'Taxable value' && i > 0 ? ' sep' : ''; return `<div class="row${sep}"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`; }).join('')}</dl>
      <div class="net"><span>Net amount</span><b>&#8377; ${n2(t.grandTotal)}</b></div>
    </div>
  </section>

  <div class="close">
  <section class="band">
    <div class="pay">
      ${upi ? `<div class="code">${qrSvg(upiUri, 80, { color: '#000000', label: 'Scan to pay by UPI' })}<div class="scan">Scan to pay<b>&#8377; ${n2(t.grandTotal)}</b></div></div>` : ''}
      <div class="ways">
        <div class="blk"><h4>${upi ? 'Pay by UPI or bank' : 'Bank details'}</h4>
          ${upi ? `<div class="upi"><small>UPI ID</small>${esc(upi.id)}</div>` : ''}
        </div>
        ${bank.length ? `<div class="bank">${bank.map(esc).join('<br/>')}</div>` : (upi ? '' : '<div class="bank">-</div>')}
      </div>
    </div>
    <div>
      <div class="blk"><h4>Terms &amp; conditions</h4></div>
      <div class="terms">${(termsText || 'E. & O.E.').split('\n').map(line => {
          const m = /^\s*(\d{1,2}[.)])\s+(.*)$/.exec(line);
          return m ? `<p class="n"><span>${esc(m[1])}</span><span>${esc(m[2])}</span></p>` : `<p>${esc(line.trim())}</p>`;
      }).join('')}</div>
    </div>
    <div class="signbox">
      <div class="for">For ${esc(seller.name || doc.businessName || '')}</div>
      <div class="sig">${doc.signatoryImage ? `<img src="${doc.signatoryImage}" alt=""/>` : ''}</div>
      <div class="bottom">
        ${viewUrl ? `<div class="verify">${qrSvg(viewUrl, 44, { color: '#000000', label: `Scan to verify this ${isInvoice ? 'invoice' : 'quotation'}` })}<div>Verify</div></div>` : '<div></div>'}
        <div class="auth">Authorised Signatory</div>
      </div>
    </div>
  </section>
  <div class="made">Computer generated ${isInvoice ? 'invoice' : 'quotation'}. Prepared in VelBiz Cloud.</div>
  </div>
</div>
</body>
</html>`;
}
