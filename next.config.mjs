/*
 * Security response headers.
 *
 * All six are now ENFORCED, including the Content Security Policy.
 *
 * WHY THE CSP WAS FLIPPED OUT OF REPORT-ONLY
 *
 * It shipped report-only because a strict policy would have broken three
 * things that are not obvious from the outside: the colour lab writes
 * inline custom properties onto the root element, fifteen components
 * carry inline style objects, and the vendored WebGL background compiles
 * shaders. Report-only gathered violations without blocking anything and
 * the reports came back clean.
 *
 * Phase 2 is what forced the decision. The site now has two public forms
 * posting to two routes that hold a bearer credential. The playbook is
 * explicit that a report-only policy is not good enough "into anything
 * with a form that hits a server", and it is right: report-only stops
 * nothing, and an injected script on a page with a form is a different
 * class of problem from one on a brochure page.
 *
 * WHAT IS STILL NOT STRICT, STATED PLAINLY
 *
 * `script-src` keeps 'unsafe-inline'. Next injects its own inline
 * bootstrap and the GA4 init block above is inline, so removing it today
 * breaks the site. That is a real weakening and it is worth being honest
 * about rather than implying the policy is tighter than it is: the fix
 * is per-request nonces, which needs middleware and turns every static
 * page dynamic. Worth doing, not worth blocking Phase 2 on.
 *
 * `style-src` keeps 'unsafe-inline' for the lab and the inline style
 * objects. Style injection is a real but much smaller problem than
 * script injection.
 *
 * `'unsafe-eval'` is gone FROM PRODUCTION. It was carried on the
 * assumption that Next's production runtime needs it; it does not, and
 * the built chunks contain no eval() or new Function() at all. React's
 * DEV build is a different story and genuinely requires it, so the grant
 * is now conditional on NODE_ENV rather than removed outright. See the
 * note above the CSP array.
 *
 * `img-src` allows cdn.simpleicons.org because the tech sphere loads its
 * icons from there at runtime. Fonts are self-hosted by next/font, so no
 * external font host is needed.
 *
 * The two Google hosts are the analytics tag and nothing else:
 * googletagmanager.com serves gtag.js, google-analytics.com receives the
 * measurements. Neither is allowed anywhere it is not needed, and no
 * other third-party origin is permitted at all, which is the reason a
 * chat widget or an embedded analytics tool cannot be dropped in without
 * this file being edited deliberately.
 */
/* Development needs one extra grant that production must never have.
 *
 * React's dev build uses eval() for debugging features: reconstructing
 * callstacks across environments, and the Turbopack refresh machinery.
 * None of that ships. So 'unsafe-eval' is granted ONLY when this config
 * is evaluated for `next dev`, and the production policy stays strict.
 *
 * Getting this wrong in the safe direction is what happened here: the
 * grant was removed outright after checking that no eval() or
 * new Function() appears in the built chunks, which is true and remains
 * true. The check was run against `npm start`, so it never exercised the
 * dev bundle, and `npm run dev` then failed on every page load with
 * "eval() is not supported in this environment".
 *
 * The lesson worth keeping: a CSP has to be verified in BOTH modes,
 * because they ship different React builds. `npm run build && npm start`
 * is the only thing that tells you about production, and it is silent
 * about development. */
const isDev = process.env.NODE_ENV !== 'production';

const CSP = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "img-src 'self' data: blob: https://cdn.simpleicons.org https://images.unsplash.com",
    "font-src 'self' data:",
    /* 'unsafe-inline' for styles is required by the lab and by every
       inline style object; Next also injects its own style tags. */
    "style-src 'self' 'unsafe-inline'",
    /* See the header: 'unsafe-inline' stays until nonces land.
       'unsafe-eval' is a DEVELOPMENT-ONLY grant, required by React's dev
       build and by Turbopack's refresh runtime. It is never present in
       the policy a visitor receives. */
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} https://www.googletagmanager.com`,
    "connect-src 'self' https://www.google-analytics.com https://www.googletagmanager.com",

    /* EXPLICIT DENIALS FOR EVERYTHING THIS SITE DOES NOT DO.

       `default-src 'self'` already covers these, so none of them changes
       what is currently allowed. They are here because 'none' is
       stricter than 'self' and because the list documents the intent: if
       somebody later adds a worker, an <iframe> or a media element, the
       page breaks loudly in review rather than quietly widening the
       policy by inheriting default-src.

       Verified against the codebase first: no `new Worker`, no
       serviceWorker registration, no <video> or <audio>, no manifest,
       and no frames. frame-src in particular is the one that keeps the
       demo pages honest, because an embedded map was considered and
       rejected on exactly this ground. */
    "worker-src 'none'",
    "manifest-src 'none'",
    "media-src 'none'",
    /* OPENED FOR ONE ORIGIN, 2026-09-15. The landing page shows the
       studio's Instagram posts as Instagram's own embed frames
       (components/newlanding-v4/Nl4Follow.js), which is the only way to
       show real posts without an app token. Nothing else may frame: the
       list is the single origin, not a wildcard, and the demo pages'
       "no embedded map" decision recorded above still stands. */
    "frame-src https://www.instagram.com",
    "child-src https://www.instagram.com",

    /* Rewrites any stray http:// subresource to https before it is
       fetched, rather than letting it fail or downgrade. Cheap, and it
       covers a hand-written link that slips through review. */
    'upgrade-insecure-requests',
].join('; ');

/*
 * VelBiz Cloud (the ERP and its admin) gets its own policy, built as the
 * site's policy with four additions and nothing else. Each is something the
 * ERP genuinely does that the brochure site does not:
 *
 *   - img-src api.qrserver.com: document previews draw their verification
 *     QR code from it (lib/pdfUtils.js qrCodeImg).
 *   - style-src fonts.googleapis.com and font-src fonts.gstatic.com: the
 *     document templates and the dashboard's print styles load their
 *     typefaces from Google Fonts.
 *   - form-action accounts.google.com: the admin sign-in form posts to
 *     NextAuth, which redirects to Google, and Chrome applies form-action
 *     to that redirect.
 *
 * Google Analytics is not loaded on these pages, so its hosts are dropped
 * here rather than carried over. The routes it covers are listed in
 * ERP_PATHS below; the marketing /cloud page and /cloud/onboarding keep the
 * site policy.
 */
const ERP_CSP = CSP
    .replace("img-src 'self' data: blob:", "img-src 'self' data: blob: https://api.qrserver.com")
    .replace("font-src 'self' data:", "font-src 'self' data: https://fonts.gstatic.com")
    .replace("style-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com")
    .replace("form-action 'self'", "form-action 'self' https://accounts.google.com")
    .replace(" https://www.googletagmanager.com`", "`")
    .replace(/script-src ([^;]*) https:\/\/www\.googletagmanager\.com/, 'script-src $1')
    .replace(/connect-src 'self'[^;]*/, "connect-src 'self'");

const ERP_PATHS = [
    '/cloud/login',
    '/cloud/dashboard/:path*',
    '/cloud/doc/:path*',
    '/admin/:path*',
    '/api/auth/:path*',
];

/*
 * The field sales app (/cloud/field) is the one place the ERP needs the
 * phone's location and camera, and the one page that is installed to a home
 * screen. It gets the ERP policy plus exactly that:
 *
 *   - manifest-src 'self': the web app manifest at /cloud/field/manifest.webmanifest.
 *   - Permissions-Policy geolocation=(self) and camera=(self): Start day,
 *     Check in, Check out and End day read the GPS, and the visiting-card
 *     photo opens the camera. The site-wide policy turns both off, and
 *     stays off everywhere else.
 *
 * Permissions-Policy belongs to the document, so the rep must ARRIVE on
 * /cloud/field with a full page load; a client-side navigation from
 * /cloud/login would keep the login page's geolocation=(). The login page
 * and the dashboard therefore send a field rep there with
 * window.location, never router.push.
 */
const FIELD_CSP = ERP_CSP.replace("manifest-src 'none'", "manifest-src 'self'");

/*
 * Maps. The hospital book (components/cloud-app/field/PlaceMap.js) and the
 * rep's Map screen (components/field/FieldMap.js) draw OpenStreetMap tiles
 * with Leaflet: images from tile.openstreetmap.org, nothing else. Nothing is
 * sent to OpenStreetMap but the tile coordinates being viewed; the rep's own
 * position is drawn on the phone and never leaves it.
 *
 * Allowed on the whole dashboard and the whole field app, not on the map
 * pages alone: a CSP belongs to the document, and both apps move between
 * pages without reloading, so a map page reached from the sidebar keeps the
 * policy of whatever page was loaded first. A per-page entry only worked when
 * the map page itself was opened by URL.
 */
const TILES = 'https://tile.openstreetmap.org';
const withTiles = (csp) => csp.replace("img-src 'self' data: blob:", `img-src 'self' data: blob: ${TILES}`);
const DASHBOARD_CSP = withTiles(ERP_CSP);
const FIELD_HEADERS = [
    { key: 'Content-Security-Policy', value: withTiles(FIELD_CSP) },
    { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(self), interest-cohort=()' },
];

/*
 * The partners' phone app (/cloud/mobile): installed to a home screen, so
 * the manifest is allowed, and it draws the rep's day on a map, so the tiles
 * are. It reads nobody's location: geolocation and the camera stay off, as
 * the site-wide Permissions-Policy has them.
 */
const MOBILE_CSP = withTiles(FIELD_CSP);

const SECURITY_HEADERS = [
    /* Clickjacking. `frame-ancestors 'none'` in the CSP above supersedes
       this for modern browsers; this is what covers the older ones. */
    { key: 'X-Frame-Options', value: 'DENY' },
    /* Stops a browser second-guessing a declared Content-Type, which is
       how a served asset gets reinterpreted as script. */
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    /* Send the full URL same-origin, only the origin cross-origin, so a
       third party never receives a full path. */
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    /* Nothing on this site uses any of these. */
    {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
    },
    /* Two years, subdomains included. Only ever honoured over HTTPS, so
       it is inert in local development. */
    {
        key: 'Strict-Transport-Security',
        value: 'max-age=63072000; includeSubDomains; preload',
    },
    { key: 'Content-Security-Policy', value: CSP },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
    /*
     * The two case-study images are the only raster assets on the site and
     * both are screenshots, so AVIF first is a real saving on a page whose
     * whole pitch is load speed.
     */
    images: {
        formats: ['image/avif', 'image/webp'],
    },
    poweredByHeader: false,
    /*
     * The app has two root layouts: app/(site) is the marketing site and
     * app/(erp) is VelBiz Cloud, the ERP and its admin. They share no CSS on
     * purpose (Tailwind's preflight and the ERP's own reset would fight), and
     * separate root layouts are what guarantee that: crossing between them
     * is a full page load. With no single root layout there is nothing to
     * compose a 404 from for an unmatched URL, so that page is
     * app/global-not-found.js, which this flag enables.
     */
    experimental: {
        globalNotFound: true,
    },
    async redirects() {
        return [
            { source: '/newlanding', destination: '/', permanent: true },
            { source: '/newlanding-v2', destination: '/', permanent: true },
            { source: '/newlanding-v3', destination: '/', permanent: true },
            { source: '/newlanding-v4', destination: '/', permanent: true },
        ];
    },
    async headers() {
        return [
            {
                source: '/:path*',
                headers: SECURITY_HEADERS,
            },
            /* Declared after the site-wide entry on purpose: when two
               entries set the same key for a path, the later one wins, so
               these replace only the CSP on the ERP routes. */
            ...ERP_PATHS.map((source) => ({
                source,
                headers: [{ key: 'Content-Security-Policy', value: ERP_CSP }],
            })),
            /* After the ERP entries, so the field app's CSP and
               Permissions-Policy replace both of theirs. */
            /* After the ERP entries, so the dashboard's map tiles replace its CSP. */
            { source: '/cloud/dashboard/:path*', headers: [{ key: 'Content-Security-Policy', value: DASHBOARD_CSP }] },
            { source: '/cloud/field', headers: FIELD_HEADERS },
            { source: '/cloud/field/:path*', headers: FIELD_HEADERS },
            { source: '/cloud/mobile', headers: [{ key: 'Content-Security-Policy', value: MOBILE_CSP }] },
            { source: '/cloud/mobile/:path*', headers: [{ key: 'Content-Security-Policy', value: MOBILE_CSP }] },
            /* The demo sites are sixteen fictional businesses. They must
               never be indexed: a fake bakery ranking for a real query is
               thin content at best, and at worst someone finds it without
               the context that it is a sample.
               This is belt and braces. Each demo route also carries a
               noindex robots meta through the layout's metadata, and
               app/robots.js disallows the path. A header is the strongest
               of the three because it applies even to a resource fetched
               directly rather than rendered, and Next composes these
               additively, so the security headers above still apply. */
            {
                source: '/demo-site/:path*',
                headers: [
                    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
                ],
            },
        ];
    },
};

// Deploy trigger: rebuild to pick up NEXT_PUBLIC_GA_MEASUREMENT_ID from Netlify env.
export default nextConfig;
