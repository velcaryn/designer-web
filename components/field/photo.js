'use client';
/**
 * Visiting-card photos are shrunk on the phone before they are sent: a 12 MP
 * camera photo is 3 to 5 MB, the card needs about 120 KB to stay readable.
 * Longest edge 1280 px, JPEG. The server refuses anything over 400 KB.
 */
import { fitWithin } from '@/lib/logoImage';

const MAX_EDGE = 1280;
const TARGET_CHARS = 380 * 1024 * 1.37; // a data URL is base64: about 4/3 of the bytes

async function decode(file) {
    if (typeof createImageBitmap === 'function') {
        try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
    }
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        await img.decode();
        return img;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** Resolves a JPEG data URL, or throws with a message for the rep. */
export async function shrinkPhoto(file) {
    if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('That is not a photo.');
    const src = await decode(file).catch(() => { throw new Error('This photo could not be read. Try taking it again.'); });
    const w = src.width || src.naturalWidth;
    const h = src.height || src.naturalHeight;
    for (const edge of [MAX_EDGE, 1024, 800]) {
        const size = fitWithin(w, h, edge);
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size.width, size.height);
        ctx.drawImage(src, 0, 0, size.width, size.height);
        for (const q of [0.72, 0.6, 0.5]) {
            const url = canvas.toDataURL('image/jpeg', q);
            if (url.length <= TARGET_CHARS) { src.close?.(); return url; }
        }
    }
    src.close?.();
    throw new Error('This photo is too large even after shrinking.');
}
