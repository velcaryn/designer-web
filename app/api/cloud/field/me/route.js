import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { istDayKey, GEOFENCE_M } from '@/lib/cloud/field/geo';
import { DEFAULT_THEME, isValidTheme } from '@/lib/themes';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/field/me - who the rep is, for the app's header and Me tab. */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, employee, db } = ctx;
        const tenant = await db.collection('tenants').findOne(
            { tenantId: user.tenantId },
            { projection: { businessName: 1, uiTheme: 1, 'branding.customHexColor': 1, 'branding.brandLogo': 1 } },
        );
        return NextResponse.json({
            employee: {
                _id: String(employee._id),
                name: employee.name,
                employeeNumber: employee.employeeNumber || '',
                designation: employee.designation || '',
                phone: employee.phone || '',
                email: employee.email || '',
                dateOfJoining: employee.dateOfJoining || null,
            },
            // Keys what the phone keeps between opens (components/field/cache.js).
            user: { id: String(user.sub) },
            username: user.username,
            business: { name: tenant?.businessName || user.businessName || '', color: tenant?.branding?.customHexColor || '', logo: tenant?.branding?.brandLogo || '' },
            // The workspace theme, painted by the app as the dashboard paints it.
            // A rep cannot read /api/cloud/theme (the fence), so it comes from here.
            theme: tenant?.uiTheme && isValidTheme(tenant.uiTheme) ? tenant.uiTheme : DEFAULT_THEME,
            today: istDayKey(),
            geofenceM: GEOFENCE_M,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/me') }, { status: 500 });
    }
}
