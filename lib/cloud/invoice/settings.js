/**
 * VelBiz Cloud - invoicing settings, per company.
 *
 * Stored on tenants.invoiceSettings. Absent fields mean the defaults below,
 * which reproduce how invoices behaved before these settings existed, so a
 * company that never opens the page sees no change. A medical wholesaler
 * (Velcaryn) has the whole set switched on.
 *
 * Pure: safe in the browser.
 */

// `fits`: item lines that still leave the totals, payment and terms on the
// first page, measured on the wholesale layout. More lines run to a second
// page, which is fine; the form only says so.
export const PAPER_SIZES = {
    A4: { label: 'A4 portrait', css: 'A4 portrait', width: '210mm', height: '297mm', fits: 28, use: 'Long bills' },
    A5L: { label: 'A5 landscape', css: 'A5 landscape', width: '210mm', height: '148mm', fits: 4, use: 'Short bills' },
};

export const NUMBERING_FORMATS = {
    calendar: 'PREFIX-2026-INV-0001 (calendar year)',
    fy: 'PREFIX-INV-26-27-0001 (financial year)',
};

export const BILL_TYPES = ['Credit', 'Cash'];

export const INVOICE_DEFAULTS = Object.freeze({
    // The compact wholesale layout: batch, expiry, MRP, manufacturer and pack
    // columns, buyer drug licence, bank details, rate-wise GST summary.
    wholesaleLayout: false,
    paperSize: 'A4',
    numbering: 'calendar',
    // Issuing an invoice takes its goods out of stock, by batch.
    issueStockOnInvoice: false,
    defaultBillType: 'Credit',
    roundOff: true,
    // Columns shown on a new invoice by default; each invoice can switch them.
    showFreeQty: false,
    showLineDiscount: false,
    showMrp: true,
    bank: { accountName: '', bankName: '', accountNo: '', ifsc: '', branch: '' },
    footerNote: '',
    // Terms printed on every new invoice; each invoice can edit its own copy.
    terms: '',
    // UPI: a QR on the invoice that opens the payer's UPI app with this
    // invoice's amount and number filled in.
    upiId: '',
    upiName: '',
});

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

/**
 * Multi-line text as typed: line breaks kept (\r\n folded to \n), other
 * control characters dropped, at most one blank line in a row.
 */
export function sanitizeMultiline(v, max = 2000) {
    return String(v ?? '')
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
        .split('\n').map(l => l.replace(/\s+$/, '')).join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, max);
}

/** A UPI virtual payment address, e.g. 9944788655@upi; '' when malformed. */
export function sanitizeUpiId(v) {
    const id = String(v ?? '').trim();
    return /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,63}$/.test(id) ? id : '';
}

export function sanitizeBank(raw) {
    const b = raw && typeof raw === 'object' ? raw : {};
    return {
        accountName: str(b.accountName, 120),
        bankName: str(b.bankName, 120),
        accountNo: str(b.accountNo, 34).replace(/\s+/g, ''),
        ifsc: str(b.ifsc, 11).toUpperCase(),
        branch: str(b.branch, 120),
    };
}

/** Only known fields, of the right type. Missing fields are left out, not defaulted. */
export function sanitizeInvoiceSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const k of ['wholesaleLayout', 'issueStockOnInvoice', 'roundOff', 'showFreeQty', 'showLineDiscount', 'showMrp']) {
        if (r[k] !== undefined) out[k] = !!r[k];
    }
    if (r.paperSize !== undefined) out.paperSize = PAPER_SIZES[r.paperSize] ? r.paperSize : 'A4';
    if (r.numbering !== undefined) out.numbering = NUMBERING_FORMATS[r.numbering] ? r.numbering : 'calendar';
    if (r.defaultBillType !== undefined) out.defaultBillType = BILL_TYPES.includes(r.defaultBillType) ? r.defaultBillType : 'Credit';
    if (r.bank !== undefined) out.bank = sanitizeBank(r.bank);
    if (r.footerNote !== undefined) out.footerNote = str(r.footerNote, 600);
    if (r.terms !== undefined) out.terms = sanitizeMultiline(r.terms, 2000);
    if (r.upiId !== undefined) out.upiId = sanitizeUpiId(r.upiId);
    if (r.upiName !== undefined) out.upiName = str(r.upiName, 100);
    return out;
}

export function resolveInvoiceSettings(tenant) {
    const s = sanitizeInvoiceSettings(tenant?.invoiceSettings);
    return { ...INVOICE_DEFAULTS, ...s, bank: { ...INVOICE_DEFAULTS.bank, ...(s.bank || {}) } };
}

/** For a company signing up now: new companies number by financial year. */
export function defaultInvoiceSettings() {
    return { numbering: 'fy' };
}

export function bankLines(bank) {
    const b = bank || {};
    const lines = [];
    if (b.bankName) lines.push(b.branch ? `${b.bankName} (${b.branch})` : b.bankName);
    if (b.accountName) lines.push(`A/c name: ${b.accountName}`);
    if (b.accountNo) lines.push(`A/c no: ${b.accountNo}`);
    if (b.ifsc) lines.push(`IFSC: ${b.ifsc}`);
    return lines;
}
