import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { getFieldUser } from '@/lib/cloud/field/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cloud/field/payslips - the rep's own line from each finalized or
 * paid payroll run. Read only, and only his line: never the run's total or
 * anybody else's pay.
 */
export async function GET(req) {
    try {
        const ctx = await getFieldUser(req);
        if (ctx.error) return ctx.error;
        const { user, db, employeeId } = ctx;
        const runs = await db.collection('erp_payroll_runs').find(
            { tenantId: user.tenantId, status: { $in: ['finalized', 'paid'] }, 'entries.employeeId': employeeId },
            { projection: { runNumber: 1, month: 1, year: 1, status: 1, entries: { $elemMatch: { employeeId } }, updatedAt: 1 } },
        ).sort({ year: -1, month: -1 }).limit(24).toArray();
        return NextResponse.json({
            payslips: runs.map(r => {
                const e = r.entries?.[0] || {};
                return {
                    runNumber: r.runNumber, month: r.month, year: r.year, status: r.status,
                    baseSalary: e.baseSalary || 0, unpaidDays: e.unpaidDays || 0, deductions: e.deductions || 0, netPay: e.netPay || 0,
                };
            }),
        });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/field/payslips') }, { status: 500 });
    }
}
