/**
 * The field sales app: what a rep's login opens, on the phone.
 *
 * A server layout so the page can carry the home-screen manifest, the iOS
 * home-screen tags and a phone viewport; everything inside is client-side
 * (components/field/FieldShell.js). next.config.mjs gives /cloud/field its
 * own headers: location and camera allowed, the manifest allowed.
 */
import FieldShell from '@/components/field/FieldShell';

export const metadata = {
    title: { default: 'VelBiz Field', template: '%s | VelBiz Field' },
    applicationName: 'VelBiz Field',
    manifest: '/cloud/field/manifest.webmanifest',
    appleWebApp: { capable: true, title: 'VelBiz Field', statusBarStyle: 'default' },
    icons: {
        icon: [{ url: '/field/icon-192.png', sizes: '192x192', type: 'image/png' }],
        apple: [{ url: '/field/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    },
    formatDetection: { telephone: false },
};

export const viewport = {
    width: 'device-width',
    initialScale: 1,
    viewportFit: 'cover',
    themeColor: '#482683',
};

export default function FieldLayout({ children }) {
    return <FieldShell>{children}</FieldShell>;
}
