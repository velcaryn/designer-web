import { NextResponse } from 'next/server';
import { getCloudDb, fetchTenantEntitlements } from '@/lib/cloudAuth';
import { moduleAllowedForTenant } from '@/lib/cloud/entitlements';
import { rateLimit, rateLimitBy, LIMITS } from '@/lib/rateLimit';
import { tenantFromKey } from './connectKeys';

/**
 * Who is calling with an integration key: the company, if the key is live,
 * the company is active, and its plan includes accounting. Otherwise the
 * response to send. Rate limited before the key is looked at, and per company
 * after.
 */
export async function connectCaller(req) {
    const limited = await rateLimit(req, 'connect-integration', LIMITS.integration);
    if (limited) return { response: limited };
    const db = await getCloudDb();
    const who = await tenantFromKey(db, req.headers.get('authorization'));
    if (!who) return { response: NextResponse.json({ error: 'The integration key was not accepted.' }, { status: 401 }) };
    const tenant = await db.collection('tenants').findOne({ tenantId: who.tenantId }, { projection: { businessName: 1, 'subscription.status': 1 } });
    if (!tenant || tenant.subscription?.status === 'pending_approval') {
        return { response: NextResponse.json({ error: 'This company is not active in VelBiz Cloud.' }, { status: 403 }) };
    }
    const entitlements = await fetchTenantEntitlements(who.tenantId);
    if (!moduleAllowedForTenant(entitlements, 'accounting')) {
        return { response: NextResponse.json({ error: 'This company’s VelBiz Cloud plan does not include accounting.' }, { status: 403 }) };
    }
    const perTenant = await rateLimitBy(who.tenantId, 'connect-integration', LIMITS.integrationPerTenant);
    if (perTenant) return { response: perTenant };
    return { db, tenantId: who.tenantId, keyId: who.keyId, name: tenant.businessName || 'VelBiz Cloud company' };
}
