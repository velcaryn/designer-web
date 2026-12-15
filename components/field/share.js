'use client';
/**
 * Share an issued quote or invoice: the phone's own share sheet where there is
 * one (WhatsApp, SMS, email, all in one), else WhatsApp on the web.
 * d: { docType, docNumber, grandTotal, link } as the field API returns it.
 */
import { formatRupees } from '@/lib/cloud/field/constants';

export async function shareDocument(d, businessName) {
    if (!d?.link) return;
    const url = `${window.location.origin}${d.link}`;
    const what = d.docType === 'Quote' ? 'Quotation' : 'Invoice';
    const text = `${what} ${d.docNumber} from ${businessName || 'us'}: ${formatRupees(d.grandTotal)}`;
    if (navigator.share) {
        try { await navigator.share({ title: `${what} ${d.docNumber}`, text, url }); return; } catch { /* closed, or not allowed: fall back */ }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`, '_blank', 'noopener');
}
