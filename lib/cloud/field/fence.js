/**
 * Which routes a field rep's session may call. Pure, so the guard script can
 * test it without a server.
 *
 * The field app's own API, and GET /api/cloud/auth (the app reads the session
 * through it, and DELETE is sign-out). Everything else, including the ERP's
 * module routes and the routes that only check for a session (erp/home,
 * theme), sees a field session as no session at all. The document PDF route
 * then falls back to its secret-key path, which is how a rep opens his own
 * quote: the key travels with the document he made.
 *
 * Admin-side field routes live under /api/cloud/erp/field/, which is outside
 * this prefix on purpose: a rep can never reach the planner or the reports.
 */
export const FIELD_API_PREFIX = '/api/cloud/field/';

export function fieldSessionMayCall(pathname) {
    const p = typeof pathname === 'string' ? pathname : '';
    if (!p) return false;
    return p === '/api/cloud/auth' || p.startsWith(FIELD_API_PREFIX);
}

/**
 * One phone at a time. A field rep's session is good only while it carries
 * the id of the account's latest sign-in (tenant_users.fieldSession.id, set by
 * POST /api/cloud/auth). Signing in on another phone writes a new id, so every
 * older session stops at its next request. A field token with no id predates
 * the rule and is refused as well: fails closed.
 */
export function fieldSessionCurrent(payload, account) {
    const sid = payload?.sid;
    return typeof sid === 'string' && sid.length > 0 && sid === account?.fieldSession?.id;
}
