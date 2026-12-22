import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';
import { VISITS } from '@/lib/cloud/field/server';
import { HISTORY_PAGE, historyMatch, historyRow } from '@/lib/cloud/field/history';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/field/history?q=&date=&mode=date|places&page=0
 *
 * The rep's own finished visits, newest first, so he can read back what he
 * entered. mode=date lists visits (completed and skipped) and can be narrowed
 * to a day; mode=places lists each hospital once, with its latest visit and how
 * many times he has been. `q` must match every word in the place, the area, the
 * notes or a person met. Read-only: nothing here changes a visit.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const sp = new URL(req.url).searchParams;
        const mode = sp.get('mode') === 'places' ? 'places' : 'date';
        const page = Math.min(200, Math.max(0, parseInt(sp.get('page'), 10) || 0));
        const skip = page * HISTORY_PAGE;

        if (mode === 'date') {
            const match = historyMatch({ tenantId: user.tenantId, employeeId, q: sp.get('q'), date: sp.get('date'), statuses: ['completed', 'skipped'] });
            const rows = await db.collection(VISITS).find(match).sort({ date: -1, seq: -1 }).skip(skip).limit(HISTORY_PAGE + 1).toArray();
            return NextResponse.json({ mode, visits: rows.slice(0, HISTORY_PAGE).map(historyRow), hasMore: rows.length > HISTORY_PAGE });
        }

        const match = historyMatch({ tenantId: user.tenantId, employeeId, q: sp.get('q'), statuses: ['completed'] });
        const groups = await db.collection(VISITS).aggregate([
            { $match: match },
            { $sort: { date: -1, seq: -1 } },
            { $group: { _id: { $ifNull: ['$clientId', '$place.name'] }, last: { $first: '$$ROOT' }, visits: { $sum: 1 } } },
            { $sort: { 'last.date': -1, 'last.seq': -1 } },
            { $skip: skip },
            { $limit: HISTORY_PAGE + 1 },
        ]).toArray();
        return NextResponse.json({
            mode,
            places: groups.slice(0, HISTORY_PAGE).map(g => ({ visits: g.visits, last: historyRow(g.last) })),
            hasMore: groups.length > HISTORY_PAGE,
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/history') }, { status: 500 });
    }
}
