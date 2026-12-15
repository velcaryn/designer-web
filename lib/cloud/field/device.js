/**
 * What a request says about the device it came from.
 *
 * Read from the browser's own hints when it sends them (Chrome and Edge send
 * Sec-CH-UA-Platform and Sec-CH-UA-Mobile on every secure request), else from
 * the User-Agent. Two uses:
 *
 *  - the label of the phone a rep is signed in on ("Android · Chrome"), so the
 *    office can see when a login moves to another phone;
 *  - `computer`: a field event sent from a desktop browser. A desktop
 *    browser's developer tools can set any location in two clicks; a phone's
 *    browser cannot, short of a mock-location app.
 *
 * Both come from the client and can be faked by someone who knows how. They are
 * evidence for the office to weigh, never a gate.
 */

const unquote = (s) => String(s ?? '').trim().replace(/^"|"$/g, '');

const PLATFORMS = [
    [/android/i, 'Android'],
    [/iphone|ipad|ipod|^ios$/i, 'iOS'],
    [/cros|chrome ?os/i, 'Chrome OS'],
    [/windows/i, 'Windows'],
    [/mac ?os|macintosh/i, 'macOS'],
    [/linux|x11/i, 'Linux'],
];
const COMPUTERS = new Set(['Windows', 'macOS', 'Linux', 'Chrome OS']);

function platformOf(hint, ua) {
    for (const src of [hint, ua]) {
        if (!src) continue;
        for (const [re, name] of PLATFORMS) if (re.test(src)) return name;
    }
    return '';
}

function browserOf(brands, ua) {
    const b = String(brands || '');
    if (/Samsung Internet/i.test(b) || /SamsungBrowser/i.test(ua)) return 'Samsung Internet';
    if (/Microsoft Edge/i.test(b) || /EdgA?\//.test(ua)) return 'Edge';
    if (/Opera/i.test(b) || /OPR\//.test(ua)) return 'Opera';
    if (/Firefox|FxiOS/.test(ua)) return 'Firefox';
    if (/Google Chrome/i.test(b) || /CriOS|Chrome\//.test(ua)) return 'Chrome';
    if (/Safari\//.test(ua)) return 'Safari';
    return b ? 'Chromium' : '';
}

/**
 * describeDevice(headers) -> { platform, mobile, browser, label, computer }
 * `headers` is a Headers object or a plain object of lower-case names.
 */
export function describeDevice(headers) {
    const get = (k) => (typeof headers?.get === 'function' ? headers.get(k) : headers?.[k]) || '';
    const ua = String(get('user-agent')).slice(0, 400);
    const platform = platformOf(unquote(get('sec-ch-ua-platform')), ua);
    const mobileHint = String(get('sec-ch-ua-mobile')).trim();
    const mobile = mobileHint === '?1' ? true : mobileHint === '?0' ? false : /Mobile|Android|iPhone|iPod/.test(ua);
    const browser = browserOf(get('sec-ch-ua'), ua);
    const label = [platform || 'Unknown device', browser].filter(Boolean).join(' · ');
    return { platform, mobile, browser, label, computer: COMPUTERS.has(platform) && !mobile };
}

/** A device id the phone made for itself (random, kept in its storage), or ''. */
export function sanitizeDeviceId(v) {
    return typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : '';
}
