/**
 * VelBiz Mobile: the partners' phone app at /cloud/mobile.
 *
 * For the owners, not the reps: where the field team is right now, where
 * they go next and what each visit found, on a map and as a timeline, with
 * the quotes, invoices, stock and prices beside it. It installs to an iPhone
 * or Android home screen as its own app.
 *
 * Reading only. Every change (planning a day, issuing an invoice, editing a
 * price) is made in the full dashboard, which the app links to. It signs in
 * with any owner or admin login; a field rep's login is sent to the field
 * app instead. next.config.mjs gives it the manifest and the map tiles.
 */
import MobileShell from '@/components/mobile/MobileShell';

export const metadata = {
    title: { default: 'VelBiz Mobile', template: '%s | VelBiz Mobile' },
    applicationName: 'VelBiz Mobile',
    manifest: '/cloud/mobile/manifest.webmanifest',
    appleWebApp: { capable: true, title: 'VelBiz', statusBarStyle: 'default' },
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

export default function MobileLayout({ children }) {
    return <MobileShell>{children}</MobileShell>;
}
