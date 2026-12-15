/**
 * Visiting-card photos. The phone downscales and re-encodes them as JPEG
 * before upload (about 120 KB); the server checks what actually arrived.
 *
 * The declared type is not trusted: the first bytes must be a real JPEG, PNG
 * or WebP signature matching it, and the decoded size must be under the cap.
 * Stored in their own collection (erp_field_media), never inline on the
 * visit, so listing visits stays light and the photos can move to object
 * storage later without touching anything else.
 */
import { MAX_PHOTO_BYTES } from './constants';

const SIGNATURES = {
    'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/png': (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    'image/webp': (b) => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

/** { mime, bytes } from a data URL, or { error }. */
export function decodeImageDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string') return { error: 'No photo was sent.' };
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!m) return { error: 'The photo must be a JPEG, PNG or WebP image.' };
    if (m[2].length > Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 4) return { error: 'The photo is too large. Try again: the app makes it smaller before sending.' };
    const bytes = Buffer.from(m[2], 'base64');
    if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) return { error: 'The photo is too large. Try again: the app makes it smaller before sending.' };
    if (!SIGNATURES[m[1]](bytes)) return { error: 'That file is not the image it claims to be.' };
    return { mime: m[1], bytes };
}

/** The response that serves a stored photo. Private: it is a person's business card. */
export function mediaResponse(media) {
    const buf = media.data?.buffer ? Buffer.from(media.data.buffer) : Buffer.from(media.data || []);
    return new Response(buf, {
        status: 200,
        headers: {
            'Content-Type': SIGNATURES[media.mime] ? media.mime : 'application/octet-stream',
            'Content-Length': String(buf.length),
            'Cache-Control': 'private, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
            'Content-Disposition': 'inline',
        },
    });
}
