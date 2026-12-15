import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { rateLimitBy, LIMITS } from '@/lib/rateLimit';
import { firstUrl, mapsLinkKind } from '@/lib/cloud/field/mapsLink';
import { resolveMapsLink } from '@/lib/cloud/field/mapsResolve';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/field/places/from-link { link }
 * A Google Maps link the rep pasted (or the whole message the Maps app
 * shared), read into { name, address, area, lat, lng, url } for the New place
 * form. Nothing is saved here; the form is, when the rep adds the visit.
 */
export async function POST(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const limited = await rateLimitBy(String(ctx.user.sub), 'maps-link', LIMITS.mapsLink);
        if (limited) return limited;
        const body = await req.json().catch(() => ({}));
        const text = String(body.link ?? '').slice(0, 2000);
        if (!mapsLinkKind(firstUrl(text))) {
            return NextResponse.json({ error: 'That is not a Google Maps link. In Maps, open the place, tap Share, then Copy link, and paste it here.' }, { status: 400 });
        }
        // Third party: fails open. A link Google will not read just means typing the details.
        const place = await resolveMapsLink(text).catch(() => null);
        if (!place) return NextResponse.json({ error: 'Could not read a place from that link. Type the details instead; your first check-in there will put it on the map.' }, { status: 422 });
        return NextResponse.json({ place });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/field/places/from-link') }, { status: 500 });
    }
}
