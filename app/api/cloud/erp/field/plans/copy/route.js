import { NextResponse } from 'next/server';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey, istDayKey } from '@/lib/cloud/field/geo';
import { MAX_STOPS_PER_DAY } from '@/lib/cloud/field/constants';
import { VISITS, visitableClient, placeSnapshot, loadDay, nextSeq } from '@/lib/cloud/field/server';
import { fieldReps } from '@/lib/cloud/field/admin';

export const dynamic = 'force-dynamic';

/**
 * POST /api/cloud/erp/field/plans/copy { employeeId, fromDate, toDates: [] }
 * Repeats a day's route on other days (a weekly beat, say). The planned
 * stops of fromDate are added to each target day, skipping a place already
 * on it. Past days are refused.
 */
export async function POST(req) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const db = await getCloudDb();
        const tenantId = user.tenantId;
        const body = await req.json().catch(() => ({}));
        const rep = (await fieldReps(db, tenantId)).find(r => r.employeeId === String(body.employeeId));
        if (!rep) return NextResponse.json({ error: 'Choose a field rep.' }, { status: 400 });
        if (!isDayKey(body.fromDate)) return NextResponse.json({ error: 'Choose the day to copy.' }, { status: 400 });
        const today = istDayKey();
        const targets = [...new Set((Array.isArray(body.toDates) ? body.toDates : []).filter(isDayKey))].filter(d => d >= today && d !== body.fromDate).slice(0, 31);
        if (!targets.length) return NextResponse.json({ error: 'Choose one or more days from today on.' }, { status: 400 });

        const source = (await loadDay(db, tenantId, rep.employeeId, body.fromDate)).visits.filter(v => v.clientId);
        if (!source.length) return NextResponse.json({ error: 'That day has no stops to copy.' }, { status: 400 });
        const now = new Date();
        let added = 0;
        for (const date of targets) {
            const existing = (await loadDay(db, tenantId, rep.employeeId, date)).visits;
            const have = new Set(existing.map(v => String(v.clientId)));
            let seq = await nextSeq(db, tenantId, rep.employeeId, date);
            let count = existing.length;
            for (const s of source) {
                if (have.has(String(s.clientId)) || count >= MAX_STOPS_PER_DAY) continue;
                const client = await visitableClient(db, tenantId, s.clientId);
                if (!client) continue;
                await db.collection(VISITS).insertOne({
                    tenantId, employeeId: rep.employeeId, employeeName: rep.name, date, seq: seq++,
                    planned: true, clientId: String(client._id), place: placeSnapshot(client), purpose: s.purpose || '',
                    status: 'planned', contacts: [], photos: [], documents: [],
                    assignedBy: { userId: String(user.sub), name: user.name || user.username || '' },
                    createdAt: now, updatedAt: now,
                });
                have.add(String(client._id));
                count += 1;
                added += 1;
            }
        }
        return NextResponse.json({ success: true, added, days: targets.length });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/erp/field/plans/copy') }, { status: 500 });
    }
}
