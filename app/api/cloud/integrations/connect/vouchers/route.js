import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { connectCaller } from '@/lib/cloud/integrations/connectAuth';
import { postConnectVouchers, checkSource, MAX_VOUCHERS } from '@/lib/cloud/integrations/connectVouchers';

/**
 * POST, with a Velcaryn Connect integration key:
 *   { source: { system: 'velcaryn-connect', hospital }, vouchers: [...] }
 * Posts each voucher into the key's company once, answering for every one:
 *   { results: [{ ref, status: 'posted' | 'exists' | 'refused', voucherNumber, reason }] }
 * At most fifty vouchers and two megabytes a call.
 */
export const dynamic = 'force-dynamic';

const MAX_BYTES = 2 * 1024 * 1024;

export async function POST(req) {
    try {
        const caller = await connectCaller(req);
        if (caller.response) return caller.response;
        if (Number(req.headers.get('content-length') || 0) > MAX_BYTES) {
            return NextResponse.json({ error: 'Too much in one call. Send at most fifty vouchers at a time.' }, { status: 413 });
        }
        const raw = await req.text();
        if (raw.length > MAX_BYTES) return NextResponse.json({ error: 'Too much in one call. Send at most fifty vouchers at a time.' }, { status: 413 });
        let body;
        try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: 'The body is not JSON.' }, { status: 400 }); }
        const hospital = checkSource(body?.source);
        if (!hospital) return NextResponse.json({ error: 'The vouchers do not say which hospital they are from.' }, { status: 400 });
        const vouchers = Array.isArray(body?.vouchers) ? body.vouchers : null;
        if (!vouchers || vouchers.length === 0 || vouchers.length > MAX_VOUCHERS) {
            return NextResponse.json({ error: `Send between 1 and ${MAX_VOUCHERS} vouchers at a time.` }, { status: 400 });
        }
        const results = await postConnectVouchers(caller.db, caller.tenantId, { hospital, vouchers });
        return NextResponse.json({ results });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'POST /api/cloud/integrations/connect/vouchers') }, { status: 500 });
    }
}
