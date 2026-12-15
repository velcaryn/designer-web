import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { fieldReps } from '@/lib/cloud/field/admin';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/erp/field/reps - the field reps, for the planner and board pickers. */
export async function GET(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const db = await getCloudDb();
        return NextResponse.json({ reps: await fieldReps(db, user.tenantId) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/reps') }, { status: 500 });
    }
}
