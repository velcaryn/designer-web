import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { sanitizePlaceType } from '@/lib/cloud/field/constants';

export const dynamic = 'force-dynamic';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * GET /api/cloud/field/places?q= - customers the rep can visit, quote or
 * invoice. Only what a rep needs: never bank details, notes or vendors.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db } = ctx;
        const q = String(new URL(req.url).searchParams.get('q') || '').trim().slice(0, 60);
        const filter = {
            tenantId: user.tenantId,
            $or: [{ roles: 'customer' }, { roles: { $exists: false } }, { roles: { $size: 0 } }],
        };
        if (q) filter.name = { $regex: escapeRegex(q), $options: 'i' };
        const rows = await db.collection('tenant_clients').find(filter, {
            projection: { name: 1, placeType: 1, area: 1, address: 1, phone: 1, contactPerson: 1, gstin: 1, geo: 1 },
        }).sort({ name: 1 }).limit(q ? 30 : 200).toArray();
        return NextResponse.json({
            places: rows.map(c => ({
                _id: String(c._id), name: c.name, placeType: sanitizePlaceType(c.placeType), area: c.area || '',
                address: c.address || '', phone: c.phone || '', contactPerson: c.contactPerson || '',
                gstin: c.gstin || '', pinned: !!c.geo,
            })),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/places') }, { status: 500 });
    }
}
