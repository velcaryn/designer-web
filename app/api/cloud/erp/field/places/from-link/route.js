import { NextResponse } from 'next/server';
import { getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { rateLimitBy, LIMITS } from '@/lib/rateLimit';
import { firstUrl, mapsLinkKind } from '@/lib/cloud/field/mapsLink';
import { resolveMapsLink } from '@/lib/cloud/field/mapsResolve';

export const dynamic = 'force-dynamic';

/** POST /api/cloud/erp/field/places/from-link { link } - the planner's New place, filled from a Google Maps link. */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const limited = await rateLimitBy(String(user.sub), 'maps-link', LIMITS.mapsLink);
        if (limited) return limited;
        const body = await req.json().catch(() => ({}));
        const text = String(body.link ?? '').slice(0, 2000);
        if (!mapsLinkKind(firstUrl(text))) {
            return NextResponse.json({ error: 'That is not a Google Maps link. Copy the link from the address bar of Google Maps, or from Share in the Maps app.' }, { status: 400 });
        }
        // Third party: fails open. A link Google will not read just means typing the details.
        const place = await resolveMapsLink(text).catch(() => null);
        if (!place) return NextResponse.json({ error: 'Could not read a place from that link. Type the details instead.' }, { status: 422 });
        return NextResponse.json({ place });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/field/places/from-link') }, { status: 500 });
    }
}
