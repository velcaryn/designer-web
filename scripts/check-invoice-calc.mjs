#!/usr/bin/env node
/**
 * check:invoice - the invoice arithmetic and the rules that keep invoices,
 * stock and the ledger in agreement.
 *
 *  1. lib/cloud/invoice/calc.js against a real supplier bill, and invariants
 *     over a few thousand random invoices: taxable + tax + round off equals
 *     the net amount to the paisa; every rate slab is the sum of its lines;
 *     CGST equals SGST; bill-discount shares add up to the bill discount.
 *  2. The tax block the ledger posts matches the invoice, round off included.
 *  3. Financial-year labels in Indian time, and place-of-supply decisions.
 *  4. The wholesale layout renders without a NaN, an "undefined" or an empty
 *     optional column, and an open quote (no customer) prints no empty
 *     Bill to block in either layout.
 *  5. Guard: every route that writes an invoice to tenant_documents prices it
 *     through lib/cloud/invoice/issue.js. A route that builds its own totals
 *     is how browser-computed numbers got into the books before.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeInvoice, resolveSupply, financialYearLabel, allocateProportionally, gstinStateCode } from '../lib/cloud/invoice/calc.js';
import { buildTaxBlock, validateTaxBlock, taxBlockOf } from '../lib/cloud/accounting/tax.js';
import { buildWholesaleHTML, printInk } from '../lib/templateEngine/wholesale.js';
import { renderDocumentHTML } from '../lib/templateEngine/index.js';
import { unitFactor, toBaseQty, fromBaseQty, perLineUnit, perBaseUnit, describeStock, sanitizePack } from '../lib/cloud/inventory/units.js';
import { upiPayUri, qrSvg } from '../lib/pdfUtils.js';
import { sanitizeMultiline, sanitizeUpiId, PAPER_SIZES } from '../lib/cloud/invoice/settings.js';
import { postalAddressText, sellerInfoOf } from '../lib/cloud/address.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };
const paise = (n) => Math.round(n * 100);

// ── 1. A real bill: Tirumala Surgicals TSD2185/26-27 ────────────────────────
{
    const r = computeInvoice({ lines: [
        { qty: 250, rate: 2.5, taxRate: 5 },
        { qty: 50, rate: 11.7, taxRate: 5 },
        { qty: 50, rate: 28, taxRate: 5 },
    ] });
    check(r.totals.taxableTotal === 2610, `supplier bill: taxable ${r.totals.taxableTotal}, expected 2610`);
    check(r.totals.cgstTotal === 65.25 && r.totals.sgstTotal === 65.25, `supplier bill: CGST/SGST ${r.totals.cgstTotal}/${r.totals.sgstTotal}, expected 65.25 each`);
    check(r.totals.grandTotal === 2741 && r.totals.roundOff === 0.5, `supplier bill: net ${r.totals.grandTotal} round off ${r.totals.roundOff}, expected 2741 and 0.50`);
    const lineTax = r.lines.reduce((s, l) => s + paise(l.taxAmount), 0);
    check(lineTax === paise(130.5), `supplier bill: line GST adds to ${lineTax / 100}, expected 130.50`);
    check(r.lines.map(l => l.taxAmount).join() === '31.25,29.25,70', `supplier bill: line GST ${r.lines.map(l => l.taxAmount).join()}, expected 31.25, 29.25, 70 as printed on the bill`);
}

// ── 1b. Invariants over random invoices ─────────────────────────────────────
{
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const rates = [0, 5, 12, 18, 28, 40];
    for (let n = 0; n < 3000; n++) {
        const lines = Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => ({
            qty: Math.floor(rnd() * 500) + (rnd() < 0.2 ? 0.5 : 0),
            freeQty: rnd() < 0.3 ? Math.floor(rnd() * 20) : 0,
            rate: Math.round(rnd() * 50000) / 100,
            discountPct: rnd() < 0.4 ? Math.round(rnd() * 2000) / 100 : 0,
            taxRate: rates[Math.floor(rnd() * rates.length)],
        }));
        const billDiscount = rnd() < 0.5 ? { type: 'percent', value: Math.round(rnd() * 1500) / 100 } : { type: 'flat', value: Math.round(rnd() * 100000) / 100 };
        const freight = rnd() < 0.3 ? { amount: Math.round(rnd() * 50000) / 100 } : {};
        const interState = rnd() < 0.3;
        const r = computeInvoice({ lines, billDiscount, freight, interState });
        const t = r.totals;
        const id = `random invoice #${n}`;

        check(paise(t.taxableTotal) + paise(t.taxTotal) + paise(t.roundOff) === paise(t.grandTotal), `${id}: taxable + tax + round off != net`);
        check(Number.isInteger(t.grandTotal), `${id}: net ${t.grandTotal} not rounded to the rupee`);
        check(Math.abs(t.roundOff) <= 0.5, `${id}: round off ${t.roundOff} over 50 paise`);
        check(paise(t.cgstTotal) + paise(t.sgstTotal) + paise(t.igstTotal) === paise(t.taxTotal), `${id}: tax parts do not add up`);
        check(interState ? t.cgstTotal === 0 && t.sgstTotal === 0 : t.igstTotal === 0, `${id}: wrong tax type for ${interState ? 'inter' : 'intra'}-state`);
        check(t.cgstTotal === t.sgstTotal, `${id}: CGST ${t.cgstTotal} != SGST ${t.sgstTotal}`);

        const slabTaxable = r.slabs.reduce((s, x) => s + paise(x.taxable), 0);
        check(slabTaxable === paise(t.taxableTotal), `${id}: slabs taxable ${slabTaxable} != total ${paise(t.taxableTotal)}`);
        for (const slab of r.slabs) {
            const members = r.lines.filter(l => Number(l.taxRate) === slab.rate);
            const lineTax = members.reduce((s, l) => s + paise(l.taxAmount), 0);
            const freightTax = t.freightAmount > 0 && t.freightTaxRate === slab.rate ? paise(t.freightTax) : 0;
            check(lineTax + freightTax === paise(slab.tax), `${id}: slab ${slab.rate}% tax ${slab.tax} != its lines ${(lineTax + freightTax) / 100}`);
            check(slab.cgst === slab.sgst, `${id}: slab ${slab.rate}% CGST != SGST`);
        }
        const shares = r.lines.reduce((s, l) => s + paise(l.billDiscountAmount), 0);
        check(shares === paise(t.billDiscountAmount), `${id}: bill discount shares ${shares} != ${paise(t.billDiscountAmount)}`);
        check(t.billDiscountAmount <= t.subtotal, `${id}: bill discount above the bill`);
        for (const l of r.lines) check(l.taxableValue >= 0, `${id}: negative taxable line`);
        // A line's printed GST is its own taxable x rate, give or take the odd
        // paisa that makes the rate total come out right.
        for (const l of r.lines) {
            const own = Math.round(paise(l.taxableValue) * l.taxRate / 100);
            check(Math.abs(paise(l.taxAmount) - own) <= 1, `${id}: line GST ${l.taxAmount} is not its own ${own / 100}`);
        }

        const block = buildTaxBlock({ computed: t });
        const v = validateTaxBlock({ ...block, grandTotal: t.grandTotal });
        check(v.ok, `${id}: tax block refused: ${v.error}`);
    }
}

// ── 1c. Edge cases ──────────────────────────────────────────────────────────
{
    const flat = computeInvoice({ lines: [{ qty: 1, rate: 100, taxRate: 18 }], billDiscount: { type: 'flat', value: 500 } });
    check(flat.totals.billDiscountAmount === 100 && flat.totals.taxableTotal === 0, 'a flat discount above the bill is capped at the bill');
    const freight = computeInvoice({ lines: [{ qty: 1, rate: 100, taxRate: 5 }, { qty: 1, rate: 100, taxRate: 12 }], freight: { amount: 50 } });
    check(freight.totals.freightTaxRate === 12 && freight.totals.freightTax === 6, `freight is taxed at the highest line rate (got ${freight.totals.freightTaxRate}% / ${freight.totals.freightTax})`);
    const none = computeInvoice({ lines: [{ qty: 3, rate: 33.33, taxRate: 0 }], roundOff: false });
    check(none.totals.grandTotal === 99.99 && none.totals.roundOff === 0, 'round off can be switched off');
    const alloc = allocateProportionally(100, [1, 1, 1]);
    check(alloc.reduce((a, b) => a + b, 0) === 100 && Math.max(...alloc) - Math.min(...alloc) <= 1, 'largest-remainder allocation');
}

// ── 2. Ledger tax block: round off kept apart from sales ────────────────────
{
    const t = computeInvoice({ lines: [{ qty: 250, rate: 2.5, taxRate: 5 }, { qty: 50, rate: 11.7, taxRate: 5 }, { qty: 50, rate: 28, taxRate: 5 }] }).totals;
    const block = buildTaxBlock({ computed: t });
    check(block.totalTaxable === 2610 && block.roundOff === 0.5, `tax block: taxable ${block.totalTaxable}, round off ${block.roundOff}`);
    const stored = { ...block, grandTotal: t.grandTotal, calcVersion: 2 };
    const back = taxBlockOf(stored);
    check(back.roundOff === 0.5 && back.totalTaxable === 2610, 'taxBlockOf reads the stored round off for calcVersion 2');
    const legacy = taxBlockOf({ totalTaxable: 100, taxTotal: 18, cgstTotal: 9, sgstTotal: 9, igstTotal: 0, grandTotal: 118, roundOff: 0.3 });
    check(legacy.roundOff === 0, 'an invoice from before calcVersion 2 posts no separate round off');
}

// ── 3. Dates and place of supply ────────────────────────────────────────────
{
    check(financialYearLabel(new Date('2026-12-14T10:00:00+05:30')) === '26-27', 'FY of Dec 2026 is 26-27');
    check(financialYearLabel(new Date('2027-03-31T23:30:00+05:30')) === '26-27', '31 March late evening IST is still 26-27');
    check(financialYearLabel(new Date('2027-04-01T00:30:00+05:30')) === '27-28', '1 April just after midnight IST is 27-28 (UTC is still 31 March)');
    check(gstinStateCode('33ABBFV8123F1ZD') === '33', 'GSTIN state code');
    const local = resolveSupply({ sellerGstin: '33ABBFV8123F1ZD', buyerGstin: '33BQAPS1066F1Z4' });
    check(!local.interState && local.placeOfSupply === '33', 'TN seller to TN buyer is intra-state');
    const kerala = resolveSupply({ sellerGstin: '33ABBFV8123F1ZD', buyerGstin: '32AAAAA0000A1Z5' });
    check(kerala.interState && kerala.placeOfSupply === '32', 'TN seller to Kerala buyer is inter-state');
    const unregistered = resolveSupply({ sellerGstin: '33ABBFV8123F1ZD', buyerGstin: '', placeOfSupply: '29' });
    check(unregistered.interState, 'unregistered buyer in Karnataka is inter-state');
    const walkIn = resolveSupply({ sellerGstin: '33ABBFV8123F1ZD', buyerGstin: '' });
    check(!walkIn.interState && walkIn.placeOfSupply === '33', 'unregistered local buyer is intra-state');
}

// ── 4. The wholesale layout renders cleanly ─────────────────────────────────
{
    const priced = computeInvoice({ lines: [
        { product: 'DISPO GUARD MASK', manufacturer: 'ROM', pack: '1s', hsnCode: '62170000', batchNo: 'G26F036059', expiryDate: '2031-05-31', mrp: 10.5, qty: 250, rate: 2.5, unitPrice: 2.5, taxRate: 5 },
        { product: 'S V SET TOP 22G', manufacturer: 'SUR', pack: '1s', hsnCode: '90189099', batchNo: '6E28S', expiryDate: '2031-04-30', mrp: 51, qty: 50, rate: 28, unitPrice: 28, taxRate: 5 },
    ] });
    const doc = {
        docType: 'Invoice', docNumber: 'VCN-INV-26-27-0001', paperSize: 'A5L', printLayout: 'wholesale', billType: 'Credit',
        calcVersion: 2, lineItems: priced.lines, taxSlabs: priced.slabs, ...priced.totals,
        totalTaxable: priced.totals.taxableTotal, taxAmount: priced.totals.taxTotal, discountAmount: 0,
        sellerInfo: { name: 'Velcaryn LLP', address: 'Tirunelveli', gstin: '33ABBFV8123F1ZD' },
        customer: { name: 'Dr Example', gstin: '33BQAPS1066F1Z4', drugLicenceNo: 'TN/TNN/20B/00000' },
        bank: { bankName: 'HDFC Bank', accountNo: '000', ifsc: 'HDFC0000000' },
        columns: { freeQty: true, lineDiscount: true, mrp: true }, createdAt: new Date().toISOString(),
    };
    const html = buildWholesaleHTML(doc);
    check(!/NaN|undefined|\[object Object\]/.test(html), 'wholesale layout prints NaN, undefined or [object Object]');
    check(html.includes('size: A5 landscape'), 'wholesale A5 sets @page size');
    check(html.includes('G26F036059') && html.includes('05/2031'), 'wholesale layout prints batch and expiry');
    check(!html.includes('>Free<') && !html.includes('>Disc%<'), 'empty Free and Disc% columns are left out even when switched on');
    check(html.includes('Two Thousand') || html.includes('two thousand') || html.includes('Rupees'), 'amount in words present');
    check(html.includes('TN/TNN/20B/00000'), 'buyer drug licence printed');

    // Terms as typed and a UPI QR carrying this invoice's amount and number.
    const terms = '1. Please check batch number.\n2. Subject to Tirunelveli jurisdiction only.\nE. & O.E.';
    const withPay = buildWholesaleHTML({ ...doc, termsText: terms, upi: { id: '9944788655@upi', name: 'VELCARYN LLP' } }, 'https://velbiz.com/cloud/doc/X/Y');
    check(withPay.includes('E. &amp; O.E.') && withPay.includes('Subject to Tirunelveli jurisdiction only.'), 'plain-text terms printed');
    check(withPay.includes('9944788655@upi') && withPay.includes('Scan to pay'), 'UPI ID and pay QR printed');
    check(!/qrserver\.com/.test(withPay), 'QR codes are drawn locally, never fetched');
    const cancelledPay = buildWholesaleHTML({ ...doc, status: 'cancelled', upi: { id: '9944788655@upi' } });
    check(!cancelledPay.includes('Scan to pay'), 'a cancelled invoice offers no pay QR');
    const headed = buildWholesaleHTML({ ...doc, termsText: 'Terms & Conditions:\n' + terms });
    check(!/Terms &amp; Conditions:/.test(headed) && (headed.match(/Terms &amp; conditions/gi) || []).length === 1, 'a typed "Terms & Conditions:" line becomes the box heading, not a second one');
    check(withPay.includes('<p class="n"><span>1.</span><span>Please check batch number.</span></p>'), 'numbered clauses hang under their own text');
    const mixed = buildWholesaleHTML({ ...doc, lineItems: [{ ...doc.lineItems[0], qty: 500, unit: 'Pcs' }, { ...doc.lineItems[0], qty: 2, unit: 'Box' }, { ...doc.lineItems[0], qty: 50, unit: 'Pcs' }] });
    check(/550<span class="u">Pcs<\/span><span class="dot"> · <\/span>2<span class="u">Box<\/span>/.test(mixed), 'quantity total is per unit (550 Pcs · 2 Box), never 552');
    check(!/>Gross amount</.test(html), 'Gross amount row is left out when it equals the taxable value');

    // An open quote from the field app names no customer. The A5 layout leaves
    // the Bill to block out instead of printing it empty; the A4 layout says
    // "Open quotation". The seller, items and totals print as usual, and only
    // a quote is ever called open.
    const openQuote = { ...doc, docType: 'Quote', docNumber: 'VCN-QT-26-27-0001', customer: {}, openQuote: true };
    const openA5 = buildWholesaleHTML(openQuote);
    check(html.includes('Bill to') && !openA5.includes('Bill to') && !/class="parties"/.test(openA5), 'an open quote on A5 prints no empty Bill to block (and a normal invoice still prints one)');
    check(openA5.includes('Velcaryn LLP') && openA5.includes('G26F036059') && !/NaN|undefined/.test(openA5), 'an open quote on A5 still prints the seller and the items');
    const openA4 = renderDocumentHTML({ ...openQuote, paperSize: 'A4', printLayout: 'classic' });
    check(openA4.includes('Open quotation') && openA4.includes('DISPO GUARD MASK'), 'an open quote on A4 is labelled "Open quotation" in the buyer box');
    const bareInvoiceA4 = renderDocumentHTML({ ...doc, customer: { gstin: '33BQAPS1066F1Z4' }, paperSize: 'A4', printLayout: 'classic' });
    check(!bareInvoiceA4.includes('Open quotation'), 'an invoice whose customer has no name is called an open quotation on A4');

    // The seller's address on two lines: street, then locality, city, state, PIN.
    const addr = postalAddressText({ line1: '1st Floor, MAK Plaza, Door No. 2/11, Kuruguthurai Road,', line2: 'Opp. Arunagiri Theatre', city: 'Tirunelveli', state: 'Tamil Nadu', pin: '627006' });
    check(addr === '1st Floor, MAK Plaza, Door No. 2/11, Kuruguthurai Road\nOpp. Arunagiri Theatre, Tirunelveli, Tamil Nadu - 627006', 'address prints street, then landmark, city, state and PIN', addr);
    check(postalAddressText({ line1: 'Door 5, Main Road', city: 'Madurai', state: 'Tamil Nadu', pin: '625001' }) === 'Door 5, Main Road\nMadurai, Tamil Nadu - 625001', 'address without a landmark');
    check(postalAddressText(null) === '' && postalAddressText({}) === '', 'no address prints nothing, not " ,  - "');
    const twoLine = buildWholesaleHTML({ ...doc, sellerInfo: { ...doc.sellerInfo, address: addr } });
    check(twoLine.includes('Kuruguthurai Road<br/>Opp. Arunagiri Theatre'), 'the wholesale layout breaks the address where it is stored');

    // Black-and-white printing. Every brand colour used as ink reaches 7:1
    // against white (a yellow or sky-blue brand would otherwise print as
    // pale grey); a colour already that dark is left exactly as chosen; and
    // no band is a solid fill of brand colour with white lettering, which a
    // mono laser prints as a heavy slab and can fill in at small sizes.
    const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const contrast = (hex) => { const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16))); return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05); };
    for (const c of ['#F2B705', '#38BDF8', '#22C55E', '#FFFFFF', '#FF7A00', '#E11D48', '#A78BFA', '#4A1088', '#000000']) {
        check(contrast(printInk(c)) >= 7, `printInk(${c}) prints below 7:1 against white`);
    }
    check(printInk('#4a1088') === '#4a1088', 'printInk changed a brand colour that was already dark enough');
    const yellow = buildWholesaleHTML({ ...doc, brandColor: '#F2B705' });
    check(!/background:\s*var\(--accent\)/.test(yellow), 'a wholesale band is a solid fill of the brand colour');
    check(!/color:\s*#fff\b/i.test(yellow.split('<body>')[0]), 'the wholesale layout prints white lettering');
    const voided = buildWholesaleHTML({ ...doc, status: 'cancelled' });
    check(voided.includes('<i class="void">CANCELLED</i>') && voided.includes('<div class="stamp">CANCELLED</div>'), 'a cancelled invoice does not say CANCELLED in its title and stamp');
    check(!/\.stamp\s*\{[^}]*z-index:\s*-/.test(voided), 'the CANCELLED stamp sits behind the page and does not show');
    // The server stores the same two lines. sellerInfoOf once built its own
    // one-line address and dropped line 2, so every server-made invoice lost
    // the landmark while the form preview showed it.
    const seller = sellerInfoOf({ businessName: 'Velcaryn LLP', contact: { phone: '9944788655', address: { line1: '1st Floor, MAK Plaza, Door No. 2/11, Kuruguthurai Road', line2: 'Opp. Arunagiri Theatre', city: 'Tirunelveli', state: 'Tamil Nadu', pin: '627006' } } });
    check(seller.address === addr && seller.state === 'Tamil Nadu' && seller.name === 'Velcaryn LLP', 'the seller block a server-made invoice stores keeps line 2 and the line break', seller.address);
    check(sellerInfoOf({}).address === '' && sellerInfoOf(null).name === '', 'a company with no address stores none');
    const issueSrc = readFileSync(new URL('../lib/cloud/invoice/issue.js', import.meta.url), 'utf8');
    check(!/function sellerInfoOf/.test(issueSrc) && /export \{ sellerInfoOf \}/.test(issueSrc), 'issue.js re-exports sellerInfoOf from lib/cloud/address.js instead of building its own address');
    check(PAPER_SIZES.A5L.fits >= 3 && PAPER_SIZES.A4.fits > PAPER_SIZES.A5L.fits, 'paper sizes say how many lines fit a page');
}

// ── 4b. Packs and loose units, UPI links, typed text ────────────────────────
{
    const box = { unit: 'Pcs', unitsPerPack: 100, packUnit: 'Box' };
    check(unitFactor(box, 'Box') === 100 && unitFactor(box, 'box ') === 100 && unitFactor(box, 'Pcs') === 1, 'Box of 100: factor 100 for Box, 1 for Pcs');
    check(unitFactor({ unit: 'Pack' }, 'Box') === 1 && unitFactor(null, 'Box') === 1, 'no pack: factor 1 whatever the unit');
    check(toBaseQty(box, 60, 'Box') === 6000 && toBaseQty(box, 6000, 'Pcs') === 6000, '60 boxes are 6000 pieces');
    check(fromBaseQty(box, 6000, 'Box') === 60 && fromBaseQty(box, 7, 'Box') === 0.07, 'pieces back to boxes');
    check(perLineUnit(box, 9.45, 'Box') === 945 && perBaseUnit(box, 945, 'Box') === 9.45, 'MRP 945.00 a box is 9.45 a piece');
    check(describeStock(box, 6000) === '6,000 Pcs (60 Box)', 'stock described in both units', describeStock(box, 6000));
    check(sanitizePack({ unitsPerPack: '1' }).unitsPerPack === 1 && sanitizePack({ unitsPerPack: 100.7 }).unitsPerPack === 100, 'pack size is a whole number of 2 or more, else 1');
    const uri = upiPayUri({ id: '9944788655@upi', name: 'VELCARYN LLP', amount: 2594, note: 'VCN-INV-26-27-0001' });
    check(uri === 'upi://pay?pa=9944788655@upi&pn=VELCARYN%20LLP&am=2594.00&cu=INR&tn=VCN-INV-26-27-0001', 'UPI link as NPCI writes it', uri);
    check(qrSvg(uri).startsWith('<svg') && qrSvg('') === '', 'QR drawn as SVG');
    check(sanitizeUpiId('9944788655@upi') === '9944788655@upi' && sanitizeUpiId('9944788655') === '' && sanitizeUpiId('a b@upi') === '', 'UPI ID shape checked');
    check(sanitizeMultiline('a\r\n\r\n\r\n\r\nb  \n\u0007c') === 'a\n\nb\nc', 'terms keep line breaks, fold blank runs, drop control characters');
}

// ── 5. Guard: invoice writers price through lib/cloud/invoice ───────────────
{
    const files = [];
    const walk = (dir) => {
        for (const name of readdirSync(dir)) {
            if (name === 'node_modules' || name.startsWith('.')) continue;
            const p = join(dir, name);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(js|mjs)$/.test(name)) files.push(p);
        }
    };
    walk(join(root, 'app'));
    walk(join(root, 'lib'));
    // Credit and debit notes are tenant_documents too, but are not invoices.
    const exempt = new Set(['app/api/cloud/erp/accounting/credit-notes/route.js']);
    let writers = 0;
    for (const f of files) {
        const rel = relative(root, f);
        const src = readFileSync(f, 'utf8');
        // Routes that make a document through the shared create path
        // (lib/cloud/invoice/create.js: the dashboard and the field app).
        if (/\bcreateDocument\(/.test(src) && !rel.startsWith('lib/cloud/invoice/')) {
            writers++;
            check(/lib\/cloud\/invoice\/create/.test(src), `${rel} calls createDocument without importing it from lib/cloud/invoice/create.js`);
        }
        if (!/collection\(['"]tenant_documents['"]\)\s*\.(insertOne|insertMany)/.test(src)) continue;
        if (exempt.has(rel)) continue;
        writers++;
        const pricesThroughIssue = /lib\/cloud\/invoice\/issue/.test(src) || (rel.startsWith('lib/cloud/invoice/') && /from '\.\/issue'/.test(src));
        check(pricesThroughIssue, `${rel} writes documents without lib/cloud/invoice/issue.js - its totals would not be recomputed`);
    }
    check(writers >= 4, `expected at least 4 invoice writers (create path, its two routes' callers, orders, recurring), found ${writers}`);

    // A cancelled invoice has its stock returned and its voucher reversed, so a
    // report that selects invoices as "anything but a draft" would count sales,
    // GST and receivables that no longer exist. Select issued invoices with
    // status: { $nin: ['draft', 'cancelled'] } instead.
    for (const f of files) {
        const src = readFileSync(f, 'utf8');
        if (/docType:\s*['"]Invoice['"]\s*,\s*status:\s*\{\s*\$ne:\s*['"]draft['"]\s*\}/.test(src)) {
            failures.push(`${relative(root, f)} selects invoices with status $ne 'draft', which counts cancelled invoices; use $nin: ['draft', 'cancelled']`);
        }
    }

    // A draft invoice numbered by financial year has no number until it is
    // issued, and its number box is read-only. If the form demands a number
    // for it, a saved draft can never be issued (this shipped once).
    const form = readFileSync(join(root, 'components/dashboard/CloudDocFormV2.js'), 'utf8');
    check(/const numberOnIssue = assignedOnIssue \|\| \(!!editId && docType === 'Invoice' && invCfg\?\.numbering === 'fy'\);/.test(form), 'CloudDocFormV2: an opened FY draft invoice is not treated as numbered on issue');
    check(/if \(!numberOnIssue && !docNumber\.trim\(\)\)/.test(form) && !/if \(!assignedOnIssue && !docNumber\.trim\(\)\)/.test(form), 'CloudDocFormV2: saving asks for a number an FY draft cannot have, so it can never be issued');
}

if (failures.length) {
    console.error(`check:invoice - ${failures.length} problem(s):`);
    for (const f of failures.slice(0, 40)) console.error(`  - ${f}`);
    process.exit(1);
}
console.log('check:invoice - clean (supplier bill reproduced, 3000 random invoices reconcile to the paisa, ledger block, FY and place of supply, wholesale layout, black-and-white print, invoice writers guarded)');
