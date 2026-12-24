#!/usr/bin/env node
/**
 * check:print - prints real invoices and quotations and measures the paper.
 *
 * Every A4 invoice once left the printer with its right-hand borders cut.
 * Chromium had laid the page out 719px wide and cut it at 718.14, and nothing
 * on the screen or in the HTML showed it: only the PDF does. So this prints
 * documents the way app/api/cloud/documents/[id]/pdf does, with the live
 * server's own font, and reads each PDF back as the shapes drawn on it.
 *
 *  1. Nothing drawn is cut by the edge of the page, in either layout.
 *  2. The left and right margins are equal to within a pixel (0.26 mm), and
 *     the page is not shrunk to fit a table too wide for it.
 *  3. Every frame is 1px and every painted edge is on a whole pixel, so no
 *     two borders come out different.
 *  4. Every line of the item table is a single stroke of half a pixel.
 *  5. Each paper holds the number of lines the form promises for it, and the
 *     totals row never starts a page alone.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { renderDocumentHTML, pdfOptions } from '../lib/templateEngine/index.js';
import { computeInvoice } from '../lib/cloud/invoice/calc.js';
import { PAPER_SIZES } from '../lib/cloud/invoice/settings.js';
import { launchPdfBrowser } from '../lib/pdfBrowser.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };
const near = (a, b, by = 0.02) => Math.abs(a - b) <= by;
const px = (n) => String(Math.round(n * 100) / 100);

// ── The PDF, read back ──────────────────────────────────────────────────────
// Every filled or stroked path, in CSS pixels from the top left of the paper,
// and what shows of it: Chromium draws each one under a clip, its own box cut
// to the page. The largest clip on a page is the page itself, so a shape that
// shows right up to that edge has lost what lay beyond it. A frame or a shadow
// is a box with a hole in it: what shows is a strip along each side of the hole.
const times = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const boxOf = (pts) => { const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
const within = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);

function readShapes(src, media) {
    let st = { m: [96 / 72, 0, 0, -96 / 72, 0, media[3] * 96 / 72], fill: '0 0 0', stroke: '0 0 0', clip: [0, 0, media[2] * 96 / 72, media[3] * 96 / 72], clipped: false, pen: 1 };
    const saved = [], shapes = [];
    let args = [], parts = [], clipping = false;
    const add = (x, y) => parts.at(-1)?.push([st.m[0] * x + st.m[2] * y + st.m[4], st.m[1] * x + st.m[3] * y + st.m[5]]);
    const finish = (color, stroked = false) => {
        if (parts.length) {
            const pen = stroked ? st.pen * Math.hypot(st.m[0], st.m[1]) / 2 : 0;
            const [x0, y0, x1, y1] = boxOf(parts.flat()), seen = within([x0 - pen, y0 - pen, x1 + pen, y1 + pen], st.clip);
            const hole = parts.length === 2 ? boxOf(parts[1]) : stroked ? [x0 + pen, y0 + pen, x1 - pen, y1 - pen] : null;
            const strips = !hole ? [seen] : [
                [seen[0], seen[1], hole[0], seen[3]], [hole[2], seen[1], seen[2], seen[3]],
                [seen[0], seen[1], seen[2], hole[1]], [seen[0], hole[3], seen[2], seen[3]],
            ].map(b => within(b, seen));
            if (color && st.clipped) for (const b of strips) if (b[2] - b[0] > 0.001 && b[3] - b[1] > 0.001) shapes.push({ color, seen: b, clip: st.clip });
            if (clipping) st = { ...st, clip: seen, clipped: true };
        }
        parts = []; clipping = false;
    };
    for (const [k] of src.matchAll(/\((?:\\.|[^\\)])*\)|<<|>>|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s/[\]()<>]+|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"]+[0-9]?\*?/g)) {
        if (/^[-+.\d]/.test(k)) { args.push(+k); continue; }
        if (/^[(/<[>\]]/.test(k)) continue;
        const a = args; args = [];
        if (k === 'q') saved.push(st);
        else if (k === 'Q') st = saved.pop() || st;
        else if (k === 'cm') st = { ...st, m: times(a.slice(-6), st.m) };
        else if (k === 'rg') st = { ...st, fill: a.slice(-3).join(' ') };
        else if (k === 'RG') st = { ...st, stroke: a.slice(-3).join(' ') };
        else if (k === 'w') st = { ...st, pen: a.at(-1) };
        else if (k === 're') { const [x, y, w, h] = a.slice(-4); parts.push([]); add(x, y); add(x + w, y); add(x + w, y + h); add(x, y + h); }
        else if (/^[mlcvy]$/.test(k)) { if (k === 'm') parts.push([]); add(a.at(-2), a.at(-1)); }
        else if (/^W\*?$/.test(k)) clipping = true;
        else if (k === 'n') finish(null);
        else if (/^(f|F|f\*|B|B\*|b|b\*)$/.test(k)) finish(st.fill);
        else if (/^[Ss]$/.test(k)) finish(st.stroke, true);
    }
    const page = shapes.map(s => s.clip).sort((a, b) => area(b) - area(a))[0];
    return shapes.map(({ color, seen }) => ({ color, seen, page }));
}

function readPdf(bytes) {
    const buf = Buffer.from(bytes), text = buf.toString('latin1');
    const at = new Map([...text.matchAll(/(?:^|\n)(\d+) 0 obj\b/g)].map(m => [Number(m[1]), m.index + m[0].length]));
    const stream = (n) => {
        const from = text.indexOf('stream', at.get(n)), start = from + (text[from + 6] === '\r' ? 8 : 7);
        const data = buf.subarray(start, text.indexOf('endstream', start));
        return (/FlateDecode/.test(text.slice(at.get(n), from)) ? zlib.inflateSync(data) : data).toString('latin1');
    };
    const pages = [];
    for (const start of at.values()) {
        const obj = text.slice(start, text.indexOf('endobj', start));
        if (!/\/Type\s*\/Page\b/.test(obj)) continue;
        const media = obj.match(/\/MediaBox\s*\[([^\]]+)\]/)[1].trim().split(/\s+/).map(Number);
        pages.push({ width: media[2] * 96 / 72, shapes: readShapes(stream(Number(obj.match(/\/Contents\s+(\d+)/)[1])), media) });
    }
    return pages;
}

// ── The live server's font ──────────────────────────────────────────────────
// Its serverless Chromium brings Open Sans and nothing else, so every document
// there prints in it. Other text widths wrap at other places.
function liveFontCss() {
    const tar = zlib.brotliDecompressSync(readFileSync(join(root, 'node_modules/@sparticuz/chromium/bin/fonts.tar.br')));
    const files = {};
    for (let o = 0; o + 512 <= tar.length && tar[o];) {
        const name = tar.toString('utf8', o, o + 100).replace(/\0.*$/s, ''), size = parseInt(tar.toString('ascii', o + 124, o + 136), 8) || 0;
        files[name.split('/').pop()] = tar.subarray(o + 512, o + 512 + size);
        o += 512 + Math.ceil(size / 512) * 512;
    }
    const face = (file, weights) => `@font-face{font-family:'Live Sans';font-weight:${weights};src:url(data:font/ttf;base64,${files[file].toString('base64')})}`;
    return `<style>${face('OpenSans-Regular.ttf', '100 500')}${face('OpenSans-Bold.ttf', '600 900')}body{font-family:'VB Rupee','Live Sans',sans-serif !important}</style></head>`;
}

// ── What is printed ─────────────────────────────────────────────────────────
const NAMES = ['Double J Stent 5Fr x 24cm (One End Closed)', 'Nelaton Catheter FG 14', 'IV Cannula with Port 20G', 'Surgical Gloves Sterile Size 7.5', 'Foley Balloon Catheter 2 Way FG 16'];
const MAKERS = ['Intermedics', 'Romsons', 'HMD', 'Surgicare', 'Polymed'];
const lineItems = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ product: NAMES[i % 5], manufacturer: MAKERS[i % 5], pack: '1x50', hsnCode: '90183990', batchNo: `B${26012 + i}`, expiryDate: '2029-11-30', mrp: 140 + i, qty: 10 + i, unit: i % 3 ? 'Pcs' : 'Box', unitPrice: 82.5 + i, taxRate: i % 4 ? 5 : 18, ...more }));
function sample(n, { items = {}, ...more } = {}) {
    const p = computeInvoice({ lines: lineItems(n, items), interState: more.taxType === 'IGST' });
    return {
        version: 'v2', docType: 'Invoice', docNumber: 'SLT-INV-26-27-0042', createdAt: '2026-12-24T06:00:00Z', billType: 'Credit', placeOfSupplyLabel: '33 - Tamil Nadu',
        paperSize: 'A4', printLayout: 'wholesale', brandColor: '#4a1088', calcVersion: 2, lineItems: p.lines, taxSlabs: p.slabs, ...p.totals,
        totalTaxable: p.totals.taxableTotal, taxAmount: p.totals.taxTotal, discountAmount: 0, interState: more.taxType === 'IGST', businessName: 'Sri Lakshmi Traders',
        companyTag1: 'Drug Licence No: TN/00/20B/00000, TN/00/21B/00000',
        sellerInfo: { name: 'Sri Lakshmi Traders', address: '1st Floor, Example Plaza, Door No. 2/11, Car Street\nOpp. the Old Theatre, Madurai, Tamil Nadu - 625001', phone: '98765 43210', email: 'accounts@example.com', gstin: '33AAAAA0000A1Z5' },
        customer: { name: 'City Care Hospital', address: '104, Medical College Road, Madurai - 625020', phone: '98765 43211' },
        bank: { bankName: 'Example Bank', branch: 'Car Street Branch', accountName: 'Sri Lakshmi Traders', accountNo: '00000000000000', ifsc: 'EXMP0000000' },
        upi: { id: 'example@upi', name: 'Sri Lakshmi Traders' }, columns: { freeQty: true, lineDiscount: true, mrp: true },
        termsText: '1. Please check batch number, expiry date and quantity at the time of delivery. Discrepancies must be reported immediately.\n2. Goods once sold will not be taken back or exchanged, except for damaged or wrongly supplied items reported at the time of delivery.\n3. Payment is due within 30 days of the invoice date.\n4. Subject to Madurai jurisdiction only.\nE. & O.E.',
        ...more,
    };
}
const quote = { docType: 'Quote', docNumber: 'SLT-QT-26-27-0007', upi: null, billType: '', termsText: 'E. & O.E.' };
const large = { freeQty: 25, discountPct: 7.5, mrp: 12345.67, unitPrice: 98765.43, qty: 1250, description: 'Sterile, single use' };
const documents = {
    'A4 invoice, 1 line': sample(1),
    'A4 invoice, full page': sample(PAPER_SIZES.A4.fits),
    'A4 invoice, 70 lines': sample(70),
    'A4 invoice, every column and large amounts': sample(6, { items: large, dueDate: '2027-01-23', notes: 'Deliver to the store before 5 pm.', shippingAddress: { sameAsBilling: false, name: 'City Care, New Block', address: '12, Bypass Road, Madurai - 625010' } }),
    'A4 invoice, IGST, cancelled': sample(3, { taxType: 'IGST', status: 'cancelled' }),
    'A4 quote': sample(5, quote),
    'A4 open quote': sample(5, { ...quote, customer: {} }),
    'A5 invoice, full page': sample(PAPER_SIZES.A5L.fits, { paperSize: 'A5L' }),
    'A5 quote, 9 lines': sample(9, { ...quote, paperSize: 'A5L' }),
    'classic invoice': sample(3, { printLayout: 'standard' }),
    'classic quote': sample(3, { ...quote, printLayout: 'standard' }),
};
// Every length at which the totals row could fall past the foot of a page.
for (let n = 40; n <= 47; n++) documents[`A4 invoice, ${n} lines`] = sample(n);
for (let n = 8; n <= 15; n++) documents[`A5 invoice, ${n} lines`] = sample(n, { paperSize: 'A5L' });

// ── Print and measure ───────────────────────────────────────────────────────
const FONT = liveFontCss();
const VIEW = 'https://example.com/cloud/doc/SLT-INV-26-27-0042/0123456789abcdef0123456789abcdef';

async function measure(browser, name, doc) {
    const wholesale = doc.printLayout === 'wholesale';
    const p = await browser.newPage();
    await p.emulateMediaType('print');
    await p.setContent(renderDocumentHTML(doc, { viewUrl: VIEW }).replace('</head>', FONT), { waitUntil: 'networkidle0' });
    await p.evaluate(() => document.fonts.ready);
    const laid = wholesale ? await p.evaluate(() => {
        const whole = (v) => Math.abs(v - Math.round(v)) < 0.02;
        const sheet = document.querySelector('.sheet').getBoundingClientRect(), off = [];
        for (const e of document.querySelectorAll('.sheet *')) {
            if (e.closest('svg, .stamp')) continue;
            const c = getComputedStyle(e);
            const painted = parseFloat(c.borderTopWidth) || parseFloat(c.borderBottomWidth) || c.boxShadow !== 'none' || c.backgroundColor !== 'rgba(0, 0, 0, 0)';
            const r = e.getBoundingClientRect();
            if (painted && ![r.left, r.top, r.right, r.bottom].every(whole)) off.push(`${e.tagName.toLowerCase()}.${e.className}`);
        }
        const frames = ['docbox', 'gstbox', 'totals', 'band'].filter((k) => { const e = document.querySelector(`.${k}`); const c = e && getComputedStyle(e); return !c || ['Top', 'Right', 'Bottom', 'Left'].some(s => c[`border${s}Width`] !== '1px'); });
        return { width: sheet.width, off: [...new Set(off)], frames, table: document.querySelector('table.items').getBoundingClientRect().width };
    }) : null;
    const pages = readPdf(await p.pdf(pdfOptions(doc)));
    await p.close();

    const all = pages.flatMap((pg, i) => pg.shapes.filter(s => s.color !== '1 1 1').map(s => ({ ...s, n: i + 1 })));
    check(all.length > 0, `${name}: the PDF could not be read back, so nothing was measured`);
    const cut = all.filter(s => s.seen[2] > s.page[2] - 0.01 || (wholesale && s.seen[3] > s.page[3] - 0.01));
    check(!cut.length, `${name}: ${cut.length} shape(s) are cut by the edge of the page (the first on page ${cut[0]?.n}, at ${px(cut[0]?.page[2])} x ${px(cut[0]?.page[3])}px)`);
    if (!wholesale || !all.length) return;

    const left = Math.min(...all.map(s => s.seen[0])), right = Math.max(...all.map(s => s.seen[2])), paper = pages[0].width;
    if (doc.status !== 'cancelled') {
        check(near(left, paper - right, 1), `${name}: the margins differ: ${px(left)}px on the left, ${px(paper - right)}px on the right`);
        check(near(right - left, laid.width), `${name}: the page is ${px(laid.width)}px wide but printed ${px(right - left)}px, so something too wide shrank it`);
    }
    check(near(laid.table, laid.width), `${name}: the item table is ${px(laid.table)}px on a page of ${px(laid.width)}px`);
    check(!laid.off.length, `${name}: painted off the pixel grid, so its edges are rounded: ${laid.off.slice(0, 4).join(', ')}`);
    check(!laid.frames.length, `${name}: not framed by 1px on all four sides: ${laid.frames.join(', ')}`);

    // One stroke under every item but the last, one over the totals row, one under the buyer.
    const strokes = all.filter(s => s.color === '0 0 0' && near(s.seen[2] - s.seen[0], laid.width) && s.seen[3] - s.seen[1] < 1);
    const wanted = doc.lineItems.length + (doc.customer.name ? 1 : 0);
    check(strokes.length === wanted, `${name}: ${strokes.length} fine lines run the full width in one stroke, not ${wanted}`);
    check(strokes.every(s => near(s.seen[3] - s.seen[1], 0.5)), `${name}: a fine line is not half a pixel thick`);

    // The totals row has the paler tint; the heading above it repeats on every page.
    const bands = all.filter(s => near(s.seen[2] - s.seen[0], laid.width) && s.seen[3] - s.seen[1] > 10 && s.color !== '0 0 0');
    const totals = bands.at(-1), heading = bands.filter(b => b.n === totals?.n && b.color !== totals?.color).at(-1);
    check(!!totals, `${name}: the totals row was not found`);
    if (heading) check(totals.seen[1] - heading.seen[3] > 10, `${name}: the totals row starts page ${totals.n} alone`);
    return pages.length;
}

const browser = await launchPdfBrowser();
try {
    const jobs = Object.entries(documents), pageCount = {};
    for (let i = 0; i < jobs.length; i += 6) {
        await Promise.all(jobs.slice(i, i + 6).map(async ([name, doc]) => { pageCount[name] = await measure(browser, name, doc); }));
    }
    for (const [size, name] of [['A4', 'A4 invoice, full page'], ['A5L', 'A5 invoice, full page']]) {
        check(pageCount[name] === 1, `${PAPER_SIZES[size].label}: the form promises ${PAPER_SIZES[size].fits} lines on a page, but they print on ${pageCount[name]}`);
    }
} finally {
    await browser.close();
}

if (failures.length) {
    console.error(`check:print - ${failures.length} problem(s):`);
    for (const f of failures.slice(0, 30)) console.error(`  - ${f}`);
    process.exit(1);
}
console.log(`check:print - clean (${Object.keys(documents).length} documents printed and read back: nothing cut, equal margins, whole pixels, single strokes, full pages)`);
