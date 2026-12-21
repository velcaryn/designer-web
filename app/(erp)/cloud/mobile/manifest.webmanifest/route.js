/**
 * VelBiz Mobile's web app manifest: "Add to Home Screen" (iPhone) or
 * "Install app" (Android) makes /cloud/mobile an app of its own, full
 * screen. Public on purpose: a browser fetches a manifest without the
 * session cookie, and nothing here is private.
 */
export const dynamic = 'force-static';

export function GET() {
    const manifest = {
        id: '/cloud/mobile',
        name: 'VelBiz Mobile',
        short_name: 'VelBiz',
        description: 'The field team live, with sales, stock and prices, for the business owners.',
        start_url: '/cloud/mobile',
        scope: '/cloud/mobile',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f5f3f9',
        theme_color: '#482683',
        icons: [
            { src: '/field/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/field/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/field/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
    };
    return new Response(JSON.stringify(manifest), {
        headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
}
