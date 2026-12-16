'use client';
/**
 * Sharing an issued quote or invoice from the phone. The PDF comes first:
 * it is what customers expect, and it opens in WhatsApp like any document.
 * The digital link is a separate choice.
 *
 * The PDF is made on the server and takes a few seconds, while a phone lets
 * a page open the share sheet only straight after a tap. So the file is
 * fetched ahead (preparePdf, started when a share button appears) and the
 * tap shares the file already in hand.
 *
 * d: { _id, docType, docNumber, grandTotal, link, pdf } as the field API returns it.
 */
import { formatRupees } from '@/lib/cloud/field/constants';

const pdfs = new Map(); // document id -> Promise<File | null>

const what = (d) => (d.docType === 'Quote' ? 'Quotation' : 'Invoice');
const shareText = (d, businessName) => `${what(d)} ${d.docNumber} from ${businessName || 'us'}: ${formatRupees(d.grandTotal)}`;

/** Fetch the document's PDF once; later calls get the same promise. Resolves null if it could not be made. */
export function preparePdf(d) {
    if (!d?.pdf) return Promise.resolve(null);
    if (!pdfs.has(d._id)) {
        const p = fetch(d.pdf, { cache: 'no-store' })
            .then(async r => {
                const type = r.headers.get('content-type') || '';
                if (!r.ok || !type.includes('pdf')) throw new Error('not a pdf');
                const blob = await r.blob();
                return new File([blob], `${what(d)} ${d.docNumber}.pdf`, { type: 'application/pdf' });
            })
            .catch(() => { pdfs.delete(d._id); return null; });
        pdfs.set(d._id, p);
    }
    return pdfs.get(d._id);
}

/**
 * Share a PDF already fetched. Call it straight from the tap, with nothing
 * awaited before it. Returns 'shared', 'saved' (downloaded where the phone
 * cannot share files) or 'cancelled'.
 */
export async function sharePdfFile(file, d, businessName) {
    if (navigator.canShare?.({ files: [file] })) {
        try {
            await navigator.share({ files: [file], title: `${what(d)} ${d.docNumber}`, text: shareText(d, businessName) });
            return 'shared';
        } catch (err) {
            if (err?.name === 'AbortError') return 'cancelled';
            // Not allowed here: save it instead, below.
        }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return 'saved';
}

/** Share the digital link: the phone's share sheet where there is one, else WhatsApp on the web. */
export async function shareLink(d, businessName) {
    if (!d?.link) return;
    const url = `${window.location.origin}${d.link}`;
    const text = shareText(d, businessName);
    if (navigator.share) {
        try { await navigator.share({ title: `${what(d)} ${d.docNumber}`, text, url }); return; } catch { /* closed, or not allowed: fall back */ }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`, '_blank', 'noopener');
}
