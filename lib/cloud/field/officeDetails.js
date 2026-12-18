/**
 * The rest of a visit, for the office: where the check-in and check-out were
 * on the map, the place's pin and listing, its address and phone as the
 * customer record has them now, the card photos, the quotes and invoices made
 * there, and the place's other visits (the last 120 days, newest first, at
 * most 8), so a stop is read against what happened there before.
 *
 * Used by the board (every visit of a day, in one call made in the
 * background) and by one visit's drawer in Reports, so both show the same.
 */
import { ObjectId } from 'mongodb';
import { mapsLink, addDays } from './geo';
import { VISITS } from './server';

const HISTORY_DAYS = 120;
const HISTORY_MAX = 8;

const metOf = (contacts) => (contacts || [])
    .map(c => [c.name, c.designation].filter(Boolean).join(', ') || c.phone || '')
    .filter(Boolean);

const oid = (x) => (ObjectId.isValid(String(x)) ? new ObjectId(String(x)) : null);

/** visits: full visit documents of one tenant. Returns { [visitId]: details }. */
export async function visitDetails(db, tenantId, visits) {
    if (!visits.length) return {};
    const docIds = visits.flatMap(v => (v.documents || []).map(d => oid(d.docId))).filter(Boolean);
    const clientKeys = [...new Set(visits.map(v => String(v.clientId || '')).filter(Boolean))];
    const clientIds = clientKeys.map(oid).filter(Boolean);
    const earliest = visits.reduce((m, v) => (v.date < m ? v.date : m), visits[0].date);
    const ownIds = visits.map(v => v._id);

    const [docs, clients, others] = await Promise.all([
        docIds.length ? db.collection('tenant_documents').find({ _id: { $in: docIds }, tenantId }, { projection: { docType: 1, docNumber: 1, status: 1, approval: 1, grandTotal: 1 } }).toArray() : [],
        clientIds.length ? db.collection('tenant_clients').find({ _id: { $in: clientIds }, tenantId }, { projection: { address: 1, phone: 1, contactPerson: 1, mapsUrl: 1 } }).toArray() : [],
        clientKeys.length ? db.collection(VISITS).find(
            { tenantId, clientId: { $in: clientKeys }, date: { $gte: addDays(earliest, -HISTORY_DAYS) }, _id: { $nin: ownIds } },
            { projection: { clientId: 1, date: 1, status: 1, outcome: 1, notes: 1, contacts: 1, employeeName: 1, skipReason: 1, nextFollowUp: 1, office: 1, checkIn: 1 } },
        ).sort({ date: -1 }).limit(500).toArray() : [],
    ]);
    const docById = new Map(docs.map(d => [String(d._id), d]));
    const clientById = new Map(clients.map(c => [String(c._id), c]));

    const out = {};
    for (const v of visits) {
        const c = clientById.get(String(v.clientId)) || null;
        out[String(v._id)] = {
            maps: { checkIn: mapsLink(v.checkIn?.fix), checkOut: mapsLink(v.checkOut?.fix), pin: mapsLink(v.place?.pin) },
            photos: (v.photos || []).map(p => `/api/cloud/erp/field/media/${p}`),
            place: { address: c?.address || v.place?.address || '', phone: c?.phone || v.place?.phone || '', contactPerson: c?.contactPerson || '', mapsUrl: c?.mapsUrl || '' },
            documents: (v.documents || []).map(x => docById.get(String(x.docId))).filter(Boolean).map(d => ({
                _id: String(d._id), docType: d.docType, docNumber: d.docNumber || null, status: d.status, approval: d.approval?.status || null, grandTotal: d.grandTotal,
            })),
            history: others
                .filter(o => String(o.clientId) === String(v.clientId) && o.date >= addDays(v.date, -HISTORY_DAYS))
                .slice(0, HISTORY_MAX)
                .map(o => ({
                    visitId: String(o._id), date: o.date, status: o.status, outcome: o.outcome || '', notes: String(o.notes || ''),
                    met: metOf(o.contacts), employeeName: o.employeeName || '', skipReason: o.skipReason || '',
                    nextFollowUp: o.nextFollowUp || null, officeNote: o.office?.note || '', checkInAt: o.checkIn?.at || null,
                })),
        };
    }
    return out;
}
