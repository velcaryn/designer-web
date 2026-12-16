/**
 * Server only: turn a pasted Google Maps link, short or long, into place
 * details. A long link is read as it is (mapsLink.js); a short one is followed
 * one redirect at a time, and only while every hop stays on Google's Maps
 * hosts. Nothing else is ever fetched, so this cannot be pointed at an
 * internal address or another site. Only the parsed fields leave this file,
 * never what Google sent.
 *
 * Google is a third party, so this fails open: when it does not answer, or
 * answers with something unexpected, the result is null and the caller asks
 * the rep to type the details instead. Saving a place never depends on it.
 */
import { firstUrl, mapsLinkKind, parseMapsUrl, textBesideUrl, guessArea } from './mapsLink.js';

const MAX_HOPS = 4;
const TIMEOUT_MS = 5000;
const MAX_BODY = 300000;

/**
 * { name, address, area, lat, lng, url } or null. `url` is the link worth
 * keeping on the place: the long one when it was found and is not huge.
 * fetchImpl is for check:field, which proves the host rules without a network.
 */
export async function resolveMapsLink(text, { fetchImpl = fetch } = {}) {
    const pasted = firstUrl(text);
    let url = pasted;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
        const kind = mapsLinkKind(url);
        if (kind === 'long') return finish(parseMapsUrl(url), url, pasted, text);
        if (kind !== 'short' || hop === MAX_HOPS) return null;
        const res = await fetchRetryingDrops(fetchImpl, url.replace(/^http:/i, 'https:'), () => ({
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0 (compatible; VelBizCloud/1.0)' },
        }));
        const location = res.headers.get('location');
        if (location) {
            discard(res);
            url = unwrapConsent(new URL(location, url).href);
            continue;
        }
        // Some short links answer with a page that sends the browser on
        // instead of a redirect: take the first Maps address written in it.
        if (res.ok) {
            const body = await readCapped(res, MAX_BODY);
            const found = body.match(/https:\/\/(?:www\.|maps\.)?google\.(?:com|co\.in)\/maps[^"'\s<>\\]*/i);
            if (found) {
                url = found[0].replace(/&amp;/g, '&');
                continue;
            }
        }
        discard(res);
        return null;
    }
    return null;
}

/**
 * One request, made again when the connection drops before Google answers,
 * up to DROP_ATTEMPTS in all. Connections to the short-link host are
 * sometimes reset straight away, twice running at worst in a test of real
 * links, and a later attempt goes through. A reset fails in a fraction of a
 * second, so the retries cost little. A timeout is not tried again: it has
 * already used its share of the route's time. options() is called per
 * attempt, so each gets a fresh timeout.
 */
const DROP_ATTEMPTS = 3;
const DROP_PAUSE_MS = 200;
async function fetchRetryingDrops(fetchImpl, url, options) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fetchImpl(url, options());
        } catch (err) {
            if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || attempt >= DROP_ATTEMPTS) throw err;
            await new Promise(resolve => setTimeout(resolve, DROP_PAUSE_MS));
        }
    }
}

/**
 * Google sends some regions to consent.google.com first, with the real
 * address in ?continue=. That address is read from the URL, never fetched
 * from the page, and the loop's host check still applies to it.
 */
function unwrapConsent(href) {
    try {
        const u = new URL(href);
        if (u.hostname === 'consent.google.com') return u.searchParams.get('continue') || href;
    } catch { /* not a URL: the host check refuses it */ }
    return href;
}

/** At most max characters of a page, without holding more than that in memory. */
async function readCapped(res, max) {
    const reader = res.body?.getReader?.();
    if (!reader) return String(await res.text()).slice(0, max);
    const decoder = new TextDecoder();
    let out = '';
    while (out.length < max) {
        const { done, value } = await reader.read();
        if (done) break;
        out += decoder.decode(value, { stream: true });
    }
    reader.cancel().catch(() => {});
    return out.slice(0, max);
}

/** Lets go of a body that will not be read, so the connection is freed at once. */
function discard(res) {
    res.body?.cancel?.().catch(() => {});
}

function finish(parsed, longUrl, pasted, text) {
    // A shared message often carries the name and address beside the link.
    const beside = textBesideUrl(text);
    const name = parsed?.name || beside.name;
    const address = parsed?.address || beside.address;
    if (!parsed && !name && !address) return null;
    return {
        name, address,
        area: parsed?.area || guessArea(address),
        lat: parsed?.lat ?? null,
        lng: parsed?.lng ?? null,
        url: longUrl.length <= 1000 ? longUrl : pasted,
    };
}
