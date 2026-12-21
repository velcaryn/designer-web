/**
 * The hospital and clinic book: every customer the field team calls on,
 * with what the visits have recorded about it.
 *
 * placeDirectory() is the list (and the map): one row per place with its
 * pin, how often it has been visited, the first and the latest visit, how
 * that visit ended, and any follow-up still open. placeRecord() is one
 * place in full: the customer record, every person met there, every visit
 * with its notes, card photos and office notes, and the quotes and
 * invoices raised for it.
 *
 * Nothing here is stored twice: the customer record and the visits are
 * the source, read together.
 */
import { ObjectId } from 'mongodb';
import { sanitizePlaceType } from './constants.js';
import { officeVisit, VISITS } from './server.js';
import { mapsLink } from './geo.js';

const CUSTOMER = { $or: [{ roles: 'customer' }, { roles: { $exists: false } }, { roles: { $size: 0 } }] };

const pinOf = (c) => (c.geo && Number.isFinite(c.geo.lat) && Number.isFinite(c.geo.lng)
    ? { lat: c.geo.lat, lng: c.geo.lng, source: c.geo.source || '' } : null);

/** An open follow-up from the latest completed visit, or null. */
function openFollowUp(latest, laterPlanned) {
    if (!latest || latest.outcome !== 'follow_up' || latest.followUpClosed?.at) return null;
    return { due: latest.nextFollowUp || null, from: latest.date, planned: laterPlanned || null };
}

export async function placeDirectory(db, tenantId, { today } = {}) {
    const [clients, visits] = await Promise.all([
        db.collection('tenant_clients').find({ tenantId, ...CUSTOMER }, {
            projection: { name: 1, placeType: 1, area: 1, address: 1, phone: 1, contactPerson: 1, geo: 1, mapsUrl: 1, fieldContacts: 1 },
        }).sort({ name: 1 }).limit(2000).toArray(),
        db.collection(VISITS).find({ tenantId, clientId: { $ne: null } }, {
            projection: { clientId: 1, date: 1, status: 1, outcome: 1, nextFollowUp: 1, followUpClosed: 1, employeeName: 1, contacts: 1, 'checkIn.at': 1 },
        }).toArray(),
    ]);

    const byClient = new Map();
    for (const v of visits) {
        const k = String(v.clientId);
        if (!byClient.has(k)) byClient.set(k, []);
        byClient.get(k).push(v);
    }

    return clients.map(c => {
        const mine = (byClient.get(String(c._id)) || []).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        const done = mine.filter(v => v.status === 'completed');
        const first = done[0] || null;
        const latest = done[done.length - 1] || null;
        const upcoming = mine.find(v => (v.status === 'planned' || v.status === 'in_progress') && (!today || v.date >= today)) || null;
        const people = new Set();
        for (const p of c.fieldContacts || []) people.add((p.phone || p.name || '').toLowerCase());
        for (const v of done) for (const p of v.contacts || []) people.add((p.phone || p.name || '').toLowerCase());
        people.delete('');
        return {
            _id: String(c._id),
            name: c.name,
            placeType: sanitizePlaceType(c.placeType),
            area: c.area || '',
            address: c.address || '',
            phone: c.phone || '',
            pin: pinOf(c),
            mapsUrl: c.mapsUrl || '',
            visits: done.length,
            skipped: mine.filter(v => v.status === 'skipped').length,
            firstVisit: first ? { date: first.date, by: first.employeeName || '' } : null,
            lastVisit: latest ? { date: latest.date, outcome: latest.outcome || '', by: latest.employeeName || '' } : null,
            nextVisit: upcoming ? { date: upcoming.date, status: upcoming.status, by: upcoming.employeeName || '' } : null,
            followUp: openFollowUp(latest, upcoming?.date),
            people: people.size,
        };
    });
}

const oid = (x) => (ObjectId.isValid(String(x)) ? new ObjectId(String(x)) : null);

/** One place in full, or null when it is not this tenant's customer. */
export async function placeRecord(db, tenantId, id, { today } = {}) {
    const _id = oid(id);
    if (!_id) return null;
    const c = await db.collection('tenant_clients').findOne({ _id, tenantId });
    if (!c) return null;

    const [visits, docs] = await Promise.all([
        db.collection(VISITS).find({ tenantId, clientId: String(c._id) }).sort({ date: 1, seq: 1 }).toArray(),
        db.collection('tenant_documents').find(
            { tenantId, $or: [{ clientId: String(c._id) }, { 'customer.name': c.name }], docType: { $in: ['Quote', 'Invoice'] } },
            { projection: { docType: 1, docNumber: 1, status: 1, grandTotal: 1, createdAt: 1, issuedAt: 1, approval: 1, visitId: 1 } },
        ).sort({ createdAt: -1 }).limit(100).toArray(),
    ]);

    // Everyone met here, once each: the customer record's own contact, the
    // people saved to it from visits, and anyone a visit names. Keyed by
    // phone, else by name; the first visit that names someone is "first met".
    const people = new Map();
    const keyOf = (p) => (String(p.phone || '').replace(/\D/g, '').slice(-10) || String(p.name || '').trim().toLowerCase());
    const addPerson = (p, seen) => {
        const k = keyOf(p);
        if (!k) return;
        const cur = people.get(k);
        if (!cur) {
            people.set(k, { name: p.name || '', designation: p.designation || '', phone: p.phone || '', email: p.email || '', firstMet: seen || null, times: seen ? 1 : 0 });
            return;
        }
        for (const f of ['name', 'designation', 'phone', 'email']) if (!cur[f] && p[f]) cur[f] = p[f];
        if (seen) { cur.times += 1; if (!cur.firstMet || seen < cur.firstMet) cur.firstMet = seen; }
    };
    if (c.contactPerson || c.phone) addPerson({ name: c.contactPerson, phone: c.phone }, null);
    for (const p of c.fieldContacts || []) addPerson(p, null);
    for (const v of visits) if (v.status === 'completed') for (const p of v.contacts || []) addPerson(p, v.date);

    const done = visits.filter(v => v.status === 'completed');
    const latest = done[done.length - 1] || null;
    const upcoming = visits.find(v => (v.status === 'planned' || v.status === 'in_progress') && (!today || v.date >= today)) || null;
    const pin = pinOf(c);

    return {
        place: {
            _id: String(c._id),
            name: c.name,
            placeType: sanitizePlaceType(c.placeType),
            area: c.area || '',
            address: c.address || '',
            phone: c.phone || '',
            email: c.email || '',
            contactPerson: c.contactPerson || '',
            gstin: c.gstin || '',
            drugLicenceNo: c.drugLicenceNo || '',
            notes: c.notes || '',
            pin,
            pinLink: pin ? mapsLink(pin) : '',
            mapsUrl: c.mapsUrl || '',
            addedAt: c.createdAt || null,
        },
        summary: {
            visits: done.length,
            skipped: visits.filter(v => v.status === 'skipped').length,
            firstVisit: done[0] ? { date: done[0].date, by: done[0].employeeName || '' } : null,
            lastVisit: latest ? { date: latest.date, outcome: latest.outcome || '', by: latest.employeeName || '' } : null,
            nextVisit: upcoming ? { date: upcoming.date, status: upcoming.status, by: upcoming.employeeName || '' } : null,
            followUp: openFollowUp(latest, upcoming?.date),
            minutesOnSite: done.reduce((s, v) => s + (Number(v.onSiteMin) || 0), 0),
        },
        people: [...people.values()].sort((a, b) => (b.times - a.times) || String(a.name).localeCompare(String(b.name))),
        // Newest first, as a record is read.
        visits: visits.slice().reverse().map(v => ({
            ...officeVisit(v),
            photoUrls: (v.photos || []).map(p => `/api/cloud/erp/field/media/${p}`),
            maps: { checkIn: mapsLink(v.checkIn?.fix), checkOut: mapsLink(v.checkOut?.fix) },
        })),
        documents: docs.map(d => ({
            _id: String(d._id), docType: d.docType, docNumber: d.docNumber || null, status: d.status,
            approval: d.approval?.status || null, grandTotal: d.grandTotal, at: d.issuedAt || d.createdAt,
        })),
    };
}
