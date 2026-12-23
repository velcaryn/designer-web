/**
 * The front door of every field app route (app/api/cloud/field/**).
 *
 * A field route serves exactly one person: the rep whose session it is. So the
 * employee is taken from the signed session (the JWT's employeeId), never from
 * the request, and every query a field route makes is scoped by tenantId AND
 * that employeeId. A rep cannot name another rep's visit, photo or document:
 * it is simply not in his scope, and reads as not found.
 *
 * Refuses, in order: no session (401, and 'signed_in_elsewhere' when the
 * login has since been used on another phone); a session that is not a field rep's,
 * including an owner or admin (403, they use the dashboard); a workspace whose
 * plan does not include Field Sales (403); an employee record that is missing
 * or no longer active (403), so marking someone inactive in HR stops the app
 * at their next tap.
 *
 * When the database cannot be read to check any of that, it refuses with 503
 * 'unavailable'. Nothing has been done at that point, so the phone treats it
 * as no signal: it keeps the tap and sends it again (components/field/api.js).
 *
 * Returns { user, employee, db } or { error } carrying a ready response.
 */
import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, replacedFieldSession, SessionUnavailableError } from '@/lib/cloudAuth';
import { istTime } from './geo.js';
import { moduleAllowedForTenant } from '@/lib/cloud/entitlements';

const deny = (status, error) => ({ error: NextResponse.json({ error }, { status }) });

export async function getFieldUser(req) {
    try {
        return await readFieldUser(req);
    } catch (err) {
        // Only a database that did not answer is worth trying again. Any other
        // fault is a real one, and goes to the route's own catch to be seen.
        if (!(err instanceof SessionUnavailableError) && !/^Mongo/.test(err?.name || '')) throw err;
        console.error('[FieldAuth] could not check the session', err);
        return {
            error: NextResponse.json(
                { error: 'VelBiz could not be reached just now. Please try again in a minute.', code: 'unavailable' },
                { status: 503, headers: { 'Retry-After': '10' } },
            ),
        };
    }
}

async function readFieldUser(req) {
    const user = await getCloudUser(req);
    if (!user) {
        // One phone at a time: say so when another phone took the login.
        const replaced = await replacedFieldSession(req);
        if (replaced) {
            const where = `${replaced.device ? ` (${replaced.device})` : ''}${replaced.at ? ` at ${istTime(replaced.at)}` : ''}`;
            return { error: NextResponse.json({ error: `Your login was used on another phone${where}, so this phone was signed out.`, code: 'signed_in_elsewhere' }, { status: 401 }) };
        }
        return deny(401, 'Please sign in again.');
    }
    if (user.role !== 'field' || !user.employeeId || !ObjectId.isValid(String(user.employeeId))) {
        return { error: NextResponse.json({ error: 'This app is for field staff. Use the dashboard.', code: 'not_field' }, { status: 403 }) };
    }
    if (!moduleAllowedForTenant(user.entitlements, 'field')) {
        return deny(403, 'Field Sales is not available on this workspace right now. Please contact your admin.');
    }
    const db = await getCloudDb();
    const employee = await db.collection('erp_employees').findOne({ _id: new ObjectId(String(user.employeeId)), tenantId: user.tenantId });
    if (!employee || employee.status !== 'active') {
        return deny(403, 'Your employee record is not active. Please contact your admin.');
    }
    return { user, employee, db, employeeId: String(employee._id) };
}

/** The visit, if it is this rep's; null otherwise (the caller answers 404). */
export async function ownVisit(db, ctx, id) {
    if (!id || !ObjectId.isValid(String(id))) return null;
    return db.collection('erp_field_visits').findOne({ _id: new ObjectId(String(id)), tenantId: ctx.user.tenantId, employeeId: ctx.employeeId });
}
