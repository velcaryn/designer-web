/**
 * Google Maps links, read without asking Google. Pure: the phone app, the
 * dashboard, the routes and scripts/check-field.mjs all use it.
 *
 * A long link, the kind a browser's address bar shows, carries the place's
 * name and position in the URL itself:
 *   https://www.google.com/maps/place/Kauvery+Hospital+Tirunelveli/@8.733618,77.72292,15z/data=!4m6!3m5!1s0x..!8m2!3d8.7336179!4d77.7229201
 *   (the pin is !3d<lat>!4d<lng>; @lat,lng is only where the map was centred)
 * An embed (the "Embed a map" code) puts it the other way round, !2d<lng>!3d<lat>,
 * with the name in !2s. A dropped pin or a search is ?q=8.73,77.72 or ?q=Name.
 *
 * A short link, the kind the Maps app shares (https://maps.app.goo.gl/..., or
 * the older https://goo.gl/maps/...), carries nothing until it is followed.
 * mapsResolve.js does that on the server, to Google's own hosts only.
 */

/** The hosts a long Google Maps link lives on. */
const LONG_HOST = /^(?:www\.|maps\.)?google\.(?:com|co\.in)$/i;
/** The hosts a short link lives on, which only redirect to a long one. */
const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl']);

const LAT = '(-?\\d{1,2}(?:\\.\\d+)?)';
const LNG = '(-?\\d{1,3}(?:\\.\\d+)?)';

function safeUrl(raw) {
    try {
        const u = new URL(String(raw || '').trim());
        return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
    } catch {
        return null;
    }
}

/**
 * The first web address in a pasted message ("Kauvery Hospital\nhttps://maps.app.goo.gl/x").
 * A ' stays inside it: a dropped pin's link is named 8°43'59.1"N and is pasted
 * with the quote unencoded. Punctuation that ends a sentence is trimmed.
 */
export function firstUrl(text) {
    const m = String(text || '').match(/https?:\/\/[^\s<>"]+/i);
    return m ? m[0].replace(/[),.;!?']+$/, '') : '';
}

/**
 * 'long' (readable as it is), 'short' (must be followed first) or null (not a
 * Google Maps link). A link with a port or a user:password part is refused:
 * no real one has either, and the resolver must only ever reach Google's
 * hosts on the standard port.
 */
export function mapsLinkKind(url) {
    const u = safeUrl(url);
    if (!u || u.port || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (SHORT_HOSTS.has(host)) return host === 'goo.gl' && !u.pathname.startsWith('/maps/') ? null : 'short';
    if (LONG_HOST.test(host) && (u.pathname.startsWith('/maps') || host.startsWith('maps.'))) return 'long';
    return null;
}

/** A pin from numbers, or null: in range, not 0,0, rounded to 6 places (about 10 cm). */
export function sanitizePin(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const lat = Number(raw.lat), lng = Number(raw.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) return null;
    return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

/** A Google Maps link worth keeping on a place, or ''. */
export function sanitizeMapsUrl(raw) {
    const url = firstUrl(raw);
    return url && url.length <= 1000 && mapsLinkKind(url) ? url : '';
}

function decodePart(s) {
    try {
        return decodeURIComponent(String(s).replace(/\+/g, ' ')).replace(/\s+/g, ' ').trim();
    } catch {
        return String(s).replace(/\+/g, ' ').trim();
    }
}

/** 8°43'59.1"N 77°43'22.5"E, the name Google gives a dropped pin. */
function fromDms(text) {
    const m = String(text).match(/(\d{1,2})°\s*(\d{1,2})'\s*([\d.]+)"\s*([NS])[\s,]*(\d{1,3})°\s*(\d{1,2})'\s*([\d.]+)"\s*([EW])/i);
    if (!m) return null;
    const lat = (Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600) * (/s/i.test(m[4]) ? -1 : 1);
    const lng = (Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600) * (/w/i.test(m[8]) ? -1 : 1);
    return sanitizePin({ lat, lng });
}

const looksLikeCoords = (t) => new RegExp(`^\\s*${LAT}\\s*,\\s*${LNG}\\s*$`).test(t) || /°/.test(t);

/** "Name, 12, Some Rd, Area, City, State 627002" into a name and an address. */
export function splitPlaceText(text) {
    const parts = String(text || '').split(',').map(p => p.trim()).filter(Boolean);
    if (!parts.length) return { name: '', address: '' };
    // An address with no place name starts with a door number: keep it all as the address.
    if (/^[\d/\- ]+[A-Za-z]?$/.test(parts[0]) || parts[0].length <= 2) return { name: '', address: parts.join(', ') };
    return { name: parts[0], address: parts.slice(1).join(', ') };
}

const STREET = /\b(?:rd|road|st|street|salai|highway|hwy|bypass|lane|main)\.?$/i;

/**
 * The locality in an Indian address, as a suggestion for the Area box:
 * "Trivandrum Rd, Palayamkottai, Tirunelveli, Tamil Nadu 627002" gives
 * Palayamkottai (the part before the city, once the state and PIN are off).
 * Only an address that ends in its state and PIN, as Google writes them, says
 * which part that is; anything shorter gets no guess rather than a wrong one,
 * and a street is never offered as an area.
 */
export function guessArea(address) {
    const parts = String(address || '').split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length && /^india$/i.test(parts[parts.length - 1])) parts.pop();
    if (!parts.length || !/\b\d{6}\b/.test(parts[parts.length - 1])) return '';
    parts.pop();
    if (parts.length < 2) return '';
    const area = parts[parts.length - 2];
    return /^\d/.test(area) || area.length > 40 || STREET.test(area) ? '' : area;
}

/**
 * What a long link says: { name, address, area, lat, lng } with whatever it
 * holds, or null when it is not a Google Maps link or holds nothing useful.
 */
export function parseMapsUrl(raw) {
    const url = firstUrl(raw) || String(raw || '');
    if (mapsLinkKind(url) !== 'long') return null;
    const u = safeUrl(url);
    const href = u.href;
    const path = u.pathname;

    // Where: the place's own pin, an embed's, the map's centre, or a coordinate query.
    let pin = null;
    const placePin = href.match(new RegExp(`!3d${LAT}!4d${LNG}`));
    if (placePin) pin = sanitizePin({ lat: placePin[1], lng: placePin[2] });
    if (!pin) {
        const embed = href.match(new RegExp(`!2d${LNG}!3d${LAT}`));
        if (embed) pin = sanitizePin({ lat: embed[2], lng: embed[1] });
    }
    // The map's centre stands for the place only on a place link or a bare map
    // view. On a directions or search link it is the middle of the route or of
    // the results, and pinning it would flag an honest check-in as off site.
    if (!pin && (path.startsWith('/maps/place/') || path.startsWith('/maps/@'))) {
        const centre = path.match(new RegExp(`@${LAT},${LNG}`));
        if (centre) pin = sanitizePin({ lat: centre[1], lng: centre[2] });
    }
    if (!pin) {
        for (const key of ['q', 'query', 'll', 'center', 'destination', 'daddr']) {
            const v = u.searchParams.get(key);
            const c = v && v.match(new RegExp(`^\\s*${LAT}\\s*,\\s*${LNG}\\s*$`));
            if (c) { pin = sanitizePin({ lat: c[1], lng: c[2] }); break; }
        }
    }

    // What: the place's name (and often its address) from the path or the query.
    const seg = (re) => { const m = path.match(re); return m ? decodePart(m[1]) : ''; };
    const dir = path.startsWith('/maps/dir/') ? path.split('/')[4] : '';
    let text = seg(/^\/maps\/place\/([^/]+)/) || seg(/^\/maps\/search\/([^/]+)/)
        || (dir && !dir.startsWith('@') && !dir.startsWith('data=') ? decodePart(dir) : '');
    if (!text) {
        for (const key of ['q', 'query', 'destination', 'daddr']) {
            const v = u.searchParams.get(key);
            if (v && !looksLikeCoords(v)) { text = v.replace(/\s+/g, ' ').trim(); break; }
        }
    }
    if (!text) {
        const named = [...href.matchAll(/!2s([^!&]+)/g)].map(m => decodePart(m[1])).find(t => t.length > 3);
        if (named) text = named;
    }
    if (text && looksLikeCoords(text)) {
        if (!pin) pin = fromDms(text);
        text = '';
    }

    const { name, address } = splitPlaceText(text);
    if (!pin && !name && !address) return null;
    return { name, address, area: guessArea(address), lat: pin?.lat ?? null, lng: pin?.lng ?? null };
}

/** The lines of a shared message other than the link: the Maps app often sends the name and address with it. */
export function textBesideUrl(text) {
    const url = firstUrl(text);
    const rest = String(text || '').replace(url, ' ').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return { name: rest[0] || '', address: rest.slice(1).join(', ') };
}
