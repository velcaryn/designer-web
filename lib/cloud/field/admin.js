/**
 * Field sales, admin side: shared reads for the planner, the board and the
 * reports. The routes that call these have already checked the Field Sales
 * permission and pass the tenant from the session.
 */
import { ObjectId } from 'mongodb';
import { NOT_DELETED } from '@/lib/userLifecycle';

/**
 * The tenant's field reps: employees with a field login, active or not (a
 * deactivated rep's history still shows), plus their login state.
 */
export async function fieldReps(db, tenantId) {
    const accounts = await db.collection('tenant_users').find(
        { tenantId, role: 'field', employeeId: { $exists: true, $ne: null }, ...NOT_DELETED },
        { projection: { employeeId: 1, username: 1, active: 1, lastLoginAt: 1, 'fieldSession.device': 1, 'fieldSession.at': 1 } },
    ).toArray();
    if (!accounts.length) return [];
    const ids = accounts.map(a => a.employeeId).filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id));
    const employees = await db.collection('erp_employees').find({ tenantId, _id: { $in: ids } }, { projection: { name: 1, designation: 1, phone: 1, status: 1, employeeNumber: 1 } }).toArray();
    const byId = new Map(employees.map(e => [String(e._id), e]));
    return accounts
        .map(a => {
            const e = byId.get(String(a.employeeId));
            if (!e) return null;
            return {
                employeeId: String(e._id), name: e.name, designation: e.designation || '', phone: e.phone || '',
                employeeNumber: e.employeeNumber || '', employeeActive: e.status === 'active',
                username: a.username, loginActive: a.active !== false, userId: String(a._id), lastLoginAt: a.lastLoginAt || null,
                // The one phone the login works on now (a sign-in elsewhere replaces it).
                device: a.fieldSession?.device || '', signedInAt: a.fieldSession?.at || null,
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Last completed visit date per client, for "not visited in 30+ days". */
export async function lastVisitByClient(db, tenantId) {
    const rows = await db.collection('erp_field_visits').aggregate([
        { $match: { tenantId, status: 'completed', clientId: { $ne: null } } },
        { $group: { _id: '$clientId', last: { $max: '$date' }, count: { $sum: 1 } } },
    ]).toArray();
    return new Map(rows.map(r => [String(r._id), { last: r.last, count: r.count }]));
}
