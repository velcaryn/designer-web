/**
 * Field sales, server side: the reads and writes the rep routes and the admin
 * routes share. Every function takes the tenant (and, for a rep, the
 * employee) from its caller, which took them from the session.
 */
import { ObjectId } from 'mongodb';
import { daySummary } from './metrics';
import { sanitizePlaceType, placeKey, isSamePlace } from './constants';
import { istTime, isApproxPin } from './geo';
import { attendanceDayBounds } from '../hr/attendanceDay';

export const VISITS = 'erp_field_visits';
export const DAYS = 'erp_field_days';
export const MEDIA = 'erp_field_media';

/** The place block stored on a visit: a snapshot, so renaming a client never rewrites history. */
export function placeSnapshot(client) {
    return {
        name: client?.name || '',
        type: sanitizePlaceType(client?.placeType),
        area: client?.area || '',
        address: client?.address || '',
        phone: client?.phone || '',
        pin: client?.geo && Number.isFinite(client.geo.lat) ? { lat: client.geo.lat, lng: client.geo.lng, ...(isApproxPin(client.geo) ? { approx: true } : {}) } : null,
    };
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The customer a place typed in as new already is, or null: see
 * isSamePlace(). Typing a place twice, on the phone or in the planner, must
 * not make two customers. Candidates are narrowed by the first three letters
 * of the name, punctuation and spacing allowed between them.
 */
export async function findSamePlace(db, tenantId, p) {
    const head = [...placeKey(p?.name)].slice(0, 3);
    if (!head.length) return null;
    const rows = await db.collection('tenant_clients').find(
        { tenantId, name: { $regex: head.map(escapeRegex).join('[\\W_]*'), $options: 'i' } },
        { projection: { name: 1, area: 1, roles: 1 } },
    ).limit(500).toArray();
    const same = rows.find(c => (Array.isArray(c.roles) && c.roles.length ? c.roles : ['customer']).includes('customer') && isSamePlace(p, c));
    return same ? visitableClient(db, tenantId, same._id) : null;
}

/** A customer that can be visited, or null. Vendors and other tenants' records never qualify. */
export async function visitableClient(db, tenantId, clientId) {
    if (!clientId || !ObjectId.isValid(String(clientId))) return null;
    const c = await db.collection('tenant_clients').findOne({ _id: new ObjectId(String(clientId)), tenantId });
    if (!c) return null;
    const roles = Array.isArray(c.roles) && c.roles.length ? c.roles : ['customer'];
    return roles.includes('customer') ? c : null;
}

/** One rep's day: the day record and the visits, in planned order. */
export async function loadDay(db, tenantId, employeeId, date) {
    const [day, visits] = await Promise.all([
        db.collection(DAYS).findOne({ tenantId, employeeId, date }),
        db.collection(VISITS).find({ tenantId, employeeId, date }).sort({ seq: 1, createdAt: 1 }).toArray(),
    ]);
    return { day, visits };
}

/** Recompute and store the day's cached totals. Returns the summary. */
export async function refreshDayTotals(db, tenantId, employeeId, date) {
    const { day, visits } = await loadDay(db, tenantId, employeeId, date);
    const summary = daySummary(day, visits);
    if (day) {
        const { inProgressId, ...totals } = summary;
        await db.collection(DAYS).updateOne({ _id: day._id }, { $set: { totals, updatedAt: new Date() } });
    }
    return summary;
}

/** The next free sequence number in a rep's day. */
export async function nextSeq(db, tenantId, employeeId, date) {
    const last = await db.collection(VISITS).find({ tenantId, employeeId, date }).sort({ seq: -1 }).limit(1).toArray();
    return (last[0]?.seq || 0) + 1;
}

/** A visit as the phone and the dashboard see it. */
export function publicVisit(v) {
    if (!v) return null;
    return {
        _id: String(v._id),
        date: v.date,
        seq: v.seq,
        planned: v.planned !== false,
        status: v.status,
        clientId: v.clientId || null,
        place: v.place,
        purpose: v.purpose || '',
        checkIn: v.checkIn || null,
        checkOut: v.checkOut || null,
        onSiteMin: v.onSiteMin ?? null,
        outcome: v.outcome || '',
        notes: v.notes || '',
        contacts: v.contacts || [],
        photos: (v.photos || []).map(String),
        documents: v.documents || [],
        nextFollowUp: v.nextFollowUp || null,
        // Planned as the follow-up of an earlier visit: { visitId, date, outcome, notes }.
        followUp: v.followUp || null,
        skipReason: v.skipReason || '',
        // When he last revised a finished visit (PATCH on a completed visit).
        editedAt: v.editedAt || null,
        employeeId: v.employeeId,
        employeeName: v.employeeName || '',
        updatedAt: v.updatedAt,
    };
}

/**
 * A visit as the office sees it: the phone's view plus the location warnings
 * (lib/cloud/field/geo.js locationWarnings). Only the admin routes under
 * /api/cloud/erp/field use this; a rep is never sent what gave him away.
 * check:field fails if a rep route calls it.
 */
export function officeVisit(v) {
    if (!v) return null;
    return {
        ...publicVisit(v),
        warnings: Array.isArray(v.warnings) ? v.warnings.map(w => ({ code: w.code, text: w.text, event: w.event, at: w.at })) : [],
        // What the office added after the visit (PATCH /api/cloud/erp/field/visits/[id]).
        // Never in publicVisit: the rep's phone does not see the office's notes on him.
        office: v.office?.note ? { note: v.office.note, by: v.office.by || null, at: v.office.at || null } : null,
        followUpClosed: v.followUpClosed?.at ? { at: v.followUpClosed.at, by: v.followUpClosed.by || null } : null,
    };
}

/** Store a contact met at a visit on the client too, once per phone number. */
export async function rememberContacts(db, tenantId, clientId, contacts, employeeName) {
    if (!clientId || !ObjectId.isValid(String(clientId)) || !contacts?.length) return;
    const client = await db.collection('tenant_clients').findOne({ _id: new ObjectId(String(clientId)), tenantId }, { projection: { fieldContacts: 1 } });
    if (!client) return;
    const list = Array.isArray(client.fieldContacts) ? [...client.fieldContacts] : [];
    const key = (c) => (c.phone || '').replace(/\D/g, '') || (c.name || '').toLowerCase();
    for (const c of contacts) {
        const k = key(c);
        if (!k) continue;
        const at = list.findIndex(x => key(x) === k);
        const entry = { ...c, metBy: employeeName || '', lastMetAt: new Date() };
        if (at === -1) list.push(entry); else list[at] = { ...list[at], ...entry };
    }
    await db.collection('tenant_clients').updateOne({ _id: client._id }, { $set: { fieldContacts: list.slice(-30), updatedAt: new Date() } });
}

/**
 * Start the rep's day: the day record and attendance marked present.
 * Idempotent: a day already started is returned as it is. `autoStarted`
 * marks a day begun by a check-in because Start day was never tapped.
 */
export async function startDay(db, { tenantId, employee, date, at, timeSource, deviceAt, fix, autoStarted = false }) {
    const employeeId = String(employee._id);
    const existing = await db.collection(DAYS).findOne({ tenantId, employeeId, date });
    if (existing?.start?.at) return { day: existing, created: false };
    const start = { at, deviceAt: deviceAt || null, timeSource, fix: fix || null, autoStarted };
    await db.collection(DAYS).updateOne(
        { tenantId, employeeId, date },
        {
            $set: { start, employeeName: employee.name, status: 'active', updatedAt: new Date() },
            $setOnInsert: { tenantId, employeeId, date, createdAt: new Date() },
        },
        { upsert: true },
    );
    await markAttendance(db, { tenantId, employee, date, checkIn: at });
    return { day: await db.collection(DAYS).findOne({ tenantId, employeeId, date }), created: true };
}

/**
 * Attendance from the field app. A row the admin marked by hand
 * (source 'manual', or any row without a source) is never overwritten:
 * the admin's word stands, the field day stays on file as evidence.
 */
export async function markAttendance(db, { tenantId, employee, date, checkIn = null, checkOut = null }) {
    const employeeId = String(employee._id);
    const { start } = attendanceDayBounds(date);
    const existing = await db.collection('erp_attendance').findOne({ tenantId, employeeId, date: start });
    if (existing && existing.source !== 'field') return { kept: true };
    const set = { tenantId, employeeId, employeeName: employee.name, date: start, status: 'present', source: 'field', updatedAt: new Date() };
    if (checkIn) set.checkIn = istTime(checkIn);
    if (checkOut) set.checkOut = istTime(checkOut);
    if (!existing) set.notes = 'Field app';
    await db.collection('erp_attendance').updateOne(
        { tenantId, employeeId, date: start },
        { $set: set, $setOnInsert: { createdAt: new Date() } },
        { upsert: true },
    );
    return { kept: false };
}
