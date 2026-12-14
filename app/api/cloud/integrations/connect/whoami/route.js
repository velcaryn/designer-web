import { NextResponse } from 'next/server';
import { safeCloudError } from '@/lib/cloudAuth';
import { connectCaller } from '@/lib/cloud/integrations/connectAuth';

/**
 * GET, with a Velcaryn Connect integration key: which company the key
 * belongs to, so the hospital can see where its books will go before it
 * posts anything. The company's name, nothing else.
 */
export const dynamic = 'force-dynamic';

export async function GET(req) {
    try {
        const caller = await connectCaller(req);
        if (caller.response) return caller.response;
        return NextResponse.json({ tenant: { name: caller.name } });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/integrations/connect/whoami') }, { status: 500 });
    }
}
