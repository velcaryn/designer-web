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
    const a5 = doc.paperSize === 'A5L';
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
        ['#', 'c num'],
        ['Product', 'l prod'],
        show.mfr ? ['Mfr', 'l'] : null,
        show.pack ? ['Pack', 'c'] : null,
        ['HSN', 'c'],
        show.batch ? ['Batch', 'l'] : null,
        show.exp ? ['Exp', 'c'] : null,
        show.mrp ? ['MRP', 'r'] : null,
        ['Qty', 'r'],
        show.free ? ['Free', 'r'] : null,
        ['Rate', 'r'],
        show.disc ? ['Disc%', 'r'] : null,
        ['GST%', 'r'],
        ['GST Amt', 'r'],
        ['Taxable', 'r strong'],
    ].filter(Boolean);

    const rowsHTML = lines.map((l, i) => {
        const batchNo = l.batchNo || (l.batches || []).map(b => b.batchNo).filter(Boolean).join(', ');
        const exp = l.expiryDate ? formatExpiry(l.expiryDate) : (l.batches || []).map(b => formatExpiry(b.expiryDate)).filter(Boolean).join(', ');
        const cells = [
            [String(i + 1), 'c num'],
            [`<div class="pn">${esc(l.product)}</div>${l.description ? `<div class="pd">${esc(l.description)}</div>` : ''}`, 'l prod', true],
            show.mfr ? [esc(l.manufacturer || ''), 'l'] : null,
            show.pack ? [esc(l.pack || ''), 'c'] : null,
            [esc(l.hsnCode || ''), 'c'],
            show.batch ? [esc(batchNo || ''), 'l mono'] : null,
            show.exp ? [esc(exp || ''), 'c'] : null,
            show.mrp ? [Number(l.mrp) > 0 ? n2(l.mrp) : '', 'r'] : null,
            [`${qtyFmt(l.qty)}${l.unit ? `<span class="u">${esc(l.unit)}</span>` : ''}`, 'r', true],
            show.free ? [Number(l.freeQty) > 0 ? qtyFmt(l.freeQty) : '', 'r'] : null,
            [n2(l.unitPrice), 'r'],
            show.disc ? [Number(l.discountPct) > 0 ? pctFmt(l.discountPct) : '', 'r'] : null,
            [pctFmt(l.taxRate), 'r'],
            [n2(l.taxAmount), 'r'],
            [n2(l.taxableValue ?? l.totalPrice), 'r strong'],
        ].filter(Boolean);
        return `<tr>${cells.map(([v, cls, raw]) => `<td class="${cls}">${raw ? v : v}</td>`).join('')}</tr>`;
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
    const footCells = head.map((h, i) => {
        if (i === 0) return `<td class="l" colspan="1"></td>`;
        if (h[0] === 'Product') return `<td class="l tl">${lines.length} item${lines.length === 1 ? '' : 's'}</td>`;
        if (i === qtyCol) return `<td class="r">${perUnit('qty') || '0'}</td>`;
        if (h[0] === 'Free') return `<td class="r">${perUnit('freeQty')}</td>`;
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
  @page { size: ${paper.css}; margin: ${a5 ? '6mm 7mm' : '9mm 10mm'}; }
  :root { --ink: #0b0f19; --ink2: #1f2937; --mute: #3d4654; --rule: #8b95a3; --hair: #c2c9d2; --accent: ${accent}; --tint: color-mix(in srgb, ${brandColor} 9%, #ffffff); --tint2: color-mix(in srgb, ${brandColor} 5%, #ffffff); }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; }
  body { font-family: ${RUPEE_FAMILY}, 'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif; color: var(--ink); font-size: ${a5 ? '7.6px' : '9px'}; line-height: 1.35; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { width: 100%; }
  @media screen { body { padding: ${a5 ? '6mm 7mm' : '9mm 10mm'}; } .sheet { max-width: ${paper.width}; margin: 0 auto; } }

  .hd { display: grid; grid-template-columns: 1fr ${a5 ? '62mm' : '72mm'}; gap: 4mm; align-items: stretch; padding-bottom: 2.2mm; border-bottom: 1.4px solid var(--accent); }
  .seller { display: flex; gap: 3mm; align-items: flex-start; min-width: 0; }
  .logo { flex: 0 0 auto; width: ${a5 ? '24mm' : '30mm'}; height: ${a5 ? '14mm' : '18mm'}; display: flex; align-items: center; }
  .logo img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
  .sname { font-size: ${a5 ? '12.5px' : '15px'}; font-weight: 800; letter-spacing: 0.2px; color: var(--accent); text-transform: uppercase; line-height: 1.15; }
  .stag { font-size: ${a5 ? '7.4px' : '8.6px'}; font-weight: 700; color: var(--ink2); margin-top: 0.6mm; }
  .saddr { color: var(--ink2); margin-top: 0.8mm; }
  .sids { margin-top: 0.8mm; font-weight: 700; color: var(--ink); }
  .sids span + span::before { content: '  |  '; color: var(--rule); font-weight: 400; }

  .docbox { border: 1.2px solid var(--accent); border-radius: 2mm; overflow: hidden; display: flex; flex-direction: column; }
  .doctitle { background: var(--tint); color: var(--accent); border-bottom: 1.6px solid var(--accent); display: flex; justify-content: space-between; align-items: center; gap: 2mm; padding: 1.3mm 2.4mm; }
  .doctitle b { font-size: ${a5 ? '10.5px' : '12px'}; font-weight: 800; letter-spacing: 1.4px; }
  .doctitle i { font-style: normal; font-size: ${a5 ? '6.8px' : '7.6px'}; font-weight: 800; letter-spacing: 0.8px; color: var(--accent); background: #fff; border: 1px solid var(--accent); border-radius: 1mm; padding: 0.2mm 1.4mm; }
  .doctitle i.void { color: #b42318; border-color: #b42318; }
  .meta { display: grid; grid-template-columns: auto 1fr; column-gap: 2.4mm; row-gap: 0.5mm; padding: 1.6mm 2.4mm; }
  .meta dt { color: var(--mute); }
  .meta dd { font-weight: 700; text-align: right; }

  .parties { display: grid; grid-template-columns: ${ship ? '1fr 1fr' : '1fr'}; gap: 4mm; padding: 2mm 0; border-bottom: 1px solid var(--hair); }
  .party h4, .blk h4 { font-size: ${a5 ? '6.4px' : '7.2px'}; letter-spacing: 1px; text-transform: uppercase; color: var(--mute); font-weight: 700; margin-bottom: 0.6mm; }
  .party .pname { font-size: ${a5 ? '9.4px' : '11px'}; font-weight: 800; }
  .party .paddr { color: var(--ink2); }
  .ids { display: flex; flex-wrap: wrap; gap: 0.4mm 4mm; margin-top: 0.7mm; }
  .ids b { color: var(--mute); font-weight: 600; margin-right: 1mm; }

  table.items { width: 100%; border-collapse: collapse; margin-top: 2mm; }
  table.items thead { display: table-header-group; }
  table.items tfoot { display: table-row-group; }
  table.items th { background: var(--tint); color: var(--ink); font-weight: 800; font-size: ${a5 ? '6.8px' : '7.8px'}; text-transform: uppercase; letter-spacing: 0.3px; padding: 1.1mm 1mm; border-top: 1.2px solid var(--accent); border-bottom: 1.2px solid var(--accent); white-space: nowrap; }
  table.items td { padding: 0.9mm 1mm; border-bottom: 1px solid var(--hair); vertical-align: top; }
  table.items tr { page-break-inside: avoid; break-inside: avoid; }
  table.items tfoot td { border-top: 1px solid var(--rule); border-bottom: 1.2px solid var(--accent); font-weight: 700; background: var(--tint2); }
  .c { text-align: center; } .r { text-align: right; white-space: nowrap; } .l { text-align: left; }
  .num { color: var(--mute); width: 4mm; }
  .prod { min-width: ${a5 ? '30mm' : '45mm'}; }
  .pn { font-weight: 700; }
  .pd { color: var(--mute); font-size: 0.92em; }
  .mono { font-family: ${RUPEE_FAMILY}, 'SFMono-Regular', Menlo, Consolas, monospace; font-size: 0.95em; letter-spacing: 0.2px; }
  .u { color: var(--mute); font-size: 0.85em; margin-left: 0.7mm; }
  .dot { color: var(--rule); }
  .strong { font-weight: 700; }
  .tl { color: var(--mute); font-weight: 600; }

  .foot { display: grid; grid-template-columns: 1fr ${a5 ? '64mm' : '74mm'}; gap: 4mm; margin-top: 2.2mm; page-break-inside: avoid; break-inside: avoid; align-items: start; }
  .left { display: flex; flex-direction: column; gap: 1.6mm; min-width: 0; }
  table.gst { border-collapse: collapse; width: 100%; }
  table.gst th, table.gst td { border: 1px solid var(--hair); padding: 0.6mm 1.2mm; font-variant-numeric: tabular-nums; }
  table.gst th { background: var(--tint); font-weight: 700; font-size: 0.92em; text-align: right; }
  table.gst th:first-child, table.gst td:first-child { text-align: left; }
  table.gst tfoot td { font-weight: 700; }
  .words { font-weight: 700; line-height: 1.4; }
  .words span { color: var(--mute); font-weight: 600; }
  .blk h4 { margin-bottom: 0.8mm; }
  .blk p { color: var(--ink2); }
  .note { color: var(--ink2); white-space: pre-line; }

  .totals { border: 1.2px solid var(--accent); border-radius: 2mm; overflow: hidden; }
  .totals dl { display: grid; grid-template-columns: 1fr auto; row-gap: 0.55mm; column-gap: 2mm; padding: 1.6mm 2.4mm; }
  .totals dt { color: var(--ink2); }
  .totals dd { text-align: right; font-weight: 600; font-variant-numeric: tabular-nums; }
  .totals dt.sep, .totals dd.sep { border-top: 1px solid var(--hair); padding-top: 0.55mm; }
  .net { background: var(--tint); color: var(--accent); border-top: 1.6px solid var(--accent); display: flex; justify-content: space-between; align-items: baseline; padding: 1.7mm 2.4mm; }
  .net span { font-size: ${a5 ? '7.6px' : '8.6px'}; letter-spacing: 1px; text-transform: uppercase; font-weight: 800; color: var(--ink); }
  .net b { font-size: ${a5 ? '14px' : '16px'}; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: 0.2px; }

  /* The closing band: how to pay, the terms, and who signs. */
  .band { display: grid; grid-template-columns: ${upi ? (a5 ? '66mm' : '68mm') : (a5 ? '50mm' : '52mm')} 1fr ${a5 ? '46mm' : '48mm'}; margin-top: 2.4mm; border: 1px solid var(--rule); border-radius: 2mm; page-break-inside: avoid; break-inside: avoid; }
  .band > div { padding: 1.8mm 2.4mm; min-width: 0; }
  .band > div + div { border-left: 1px solid var(--hair); }
  .pay { display: flex; gap: 2.4mm; align-items: flex-start; }
  .pay .code { flex: 0 0 auto; text-align: center; }
  .pay .code svg { width: ${a5 ? '21mm' : '24mm'} !important; height: ${a5 ? '21mm' : '24mm'} !important; }
  .pay .scan { font-size: 0.9em; font-weight: 700; color: var(--accent); margin-top: 0.3mm; line-height: 1.25; letter-spacing: 0.2px; }
  .pay .scan b { display: block; color: var(--ink); font-size: 1.08em; }
  .pay .ways { min-width: 0; display: flex; flex-direction: column; gap: 1.2mm; }
  .pay .upi { font-weight: 700; color: var(--ink); word-break: break-all; }
  .pay .upi small { display: block; font-size: 0.86em; color: var(--mute); font-weight: 600; letter-spacing: 0.6px; text-transform: uppercase; }
  .pay .bank { color: var(--ink2); }
  .terms { color: var(--ink2); line-height: 1.38; font-size: ${a5 ? '7.1px' : '8.4px'}; }
  .terms p { min-height: 1em; }
  /* A numbered clause wraps under its own text, not under the number. */
  .terms p.n { display: grid; grid-template-columns: ${a5 ? '3.2mm' : '3.8mm'} 1fr; }
  .signbox { display: flex; flex-direction: column; justify-content: space-between; min-height: ${a5 ? '24mm' : '28mm'}; }
  .signbox .for { font-weight: 700; text-align: right; }
  .signbox .sig img { max-height: ${a5 ? '9mm' : '11mm'}; display: block; margin-left: auto; }
  .signbox .bottom { display: flex; justify-content: space-between; align-items: flex-end; gap: 2mm; }
  .signbox .auth { color: var(--mute); text-align: right; }
  .verify { text-align: center; color: var(--mute); font-size: 0.8em; line-height: 1.2; }
  .verify svg { width: ${a5 ? '11mm' : '13mm'} !important; height: ${a5 ? '11mm' : '13mm'} !important; }

  .made { margin-top: 1.2mm; text-align: center; color: var(--mute); font-size: ${a5 ? '6.2px' : '7px'}; letter-spacing: 0.3px; }
  /* Outlined, not filled, so every figure under it still reads, in colour
     and in black and white. */
  .stamp { position: fixed; top: 42%; left: 50%; z-index: 5; pointer-events: none; transform: translate(-50%, -50%) rotate(-18deg); font-size: 64px; font-weight: 900; letter-spacing: 8px; color: transparent; -webkit-text-stroke: 1.6px rgba(180, 35, 24, 0.7); border: 3px solid rgba(180, 35, 24, 0.55); padding: 2mm 8mm; border-radius: 4mm; }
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
    <thead><tr>${head.map(([label, cls]) => `<th class="${cls}">${esc(label)}</th>`).join('')}</tr></thead>
    <tbody>${rowsHTML}</tbody>
    <tfoot><tr>${footCells}</tr></tfoot>
  </table>

  <section class="foot">
    <div class="left">
      ${slabs.length ? `<table class="gst">
        <thead><tr><th>GST</th><th>Taxable</th>${inter ? '<th>IGST</th>' : '<th>CGST</th><th>SGST</th>'}<th>Total tax</th></tr></thead>
        <tbody>${gstRows}</tbody>
        <tfoot><tr><td>Total</td><td class="r">${n2(t.totalTaxable ?? t.taxableTotal)}</td>${inter ? `<td class="r">${n2(t.igstTotal)}</td>` : `<td class="r">${n2(t.cgstTotal)}</td><td class="r">${n2(t.sgstTotal)}</td>`}<td class="r">${n2(taxTotal)}</td></tr></tfoot>
      </table>` : ''}
      <div class="words"><span>Amount in words:</span> ${esc(amountInWords(t.grandTotal))}</div>
      ${doc.notes ? `<div class="blk"><h4>Notes</h4><p class="note">${esc(doc.notes)}</p></div>` : ''}
      ${footerNote ? `<p class="note">${esc(footerNote)}</p>` : ''}
    </div>
    <div class="totals">
      <dl>${sumRows.map(([k, v], i) => { const sep = k === 'Taxable value' && i > 0 ? ' class="sep"' : ''; return `<dt${sep}>${esc(k)}</dt><dd${sep}>${esc(v)}</dd>`; }).join('')}</dl>
      <div class="net"><span>Net amount</span><b>&#8377; ${n2(t.grandTotal)}</b></div>
    </div>
  </section>

  <section class="band">
    <div class="pay">
      ${upi ? `<div class="code">${qrSvg(upiUri, 80, { label: 'Scan to pay by UPI' })}<div class="scan">Scan to pay<b>&#8377; ${n2(t.grandTotal)}</b></div></div>` : ''}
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
        ${viewUrl ? `<div class="verify">${qrSvg(viewUrl, 44, { color: '#111827', label: `Scan to verify this ${isInvoice ? 'invoice' : 'quotation'}` })}<div>Verify</div></div>` : '<div></div>'}
        <div class="auth">Authorised Signatory</div>
      </div>
    </div>
  </section>
  <div class="made">Computer generated ${isInvoice ? 'invoice' : 'quotation'}. Prepared in VelBiz Cloud.</div>
</div>
</body>
</html>`;
}
