import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { getCloudDb, getCloudUser, safeCloudError } from '@/lib/cloudAuth';
import { permissionDenied } from '@/lib/permissions';
import { isDayKey } from '@/lib/cloud/field/geo';
import { visitDetails } from '@/lib/cloud/field/officeDetails';
import { sanitizeNotes } from '@/lib/cloud/field/constants';
import { VISITS, officeVisit } from '@/lib/cloud/field/server';

export const dynamic = 'force-dynamic';

/** GET /api/cloud/erp/field/visits/[id] - one visit in full, with the same details the board loads (officeDetails.js). */
export async function GET(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const db = await getCloudDb();
        const v = await db.collection(VISITS).findOne({ _id: new ObjectId(id), tenantId: user.tenantId });
        if (!v) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const details = (await visitDetails(db, user.tenantId, [v]))[String(v._id)];
        return NextResponse.json({ visit: officeVisit(v), ...details });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'GET /api/cloud/erp/field/visits/[id]') }, { status: 500 });
    }
}

const OFFICE_NOTE_MAX = 1000;

/**
 * PATCH /api/cloud/erp/field/visits/[id] - what the office adds to a visit
 * after the fact. Only these fields, each optional:
 *   officeNote       text, '' clears it
 *   nextFollowUp     an IST day key or null; a "Follow-up needed" visit only
 *   followUpClosed   true marks that follow-up done, false opens it again
 * The rep's own record (outcome, notes, people met) is never rewritten here.
 */
export async function PATCH(req, context) {
    try {
        const user = await getCloudUser(req);
        if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const denied = permissionDenied(user, 'field');
        if (denied) return denied;
        const { id } = await context.params;
        if (!ObjectId.isValid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
        const body = await req.json().catch(() => ({}));
        const db = await getCloudDb();
        const v = await db.collection(VISITS).findOne({ _id: new ObjectId(id), tenantId: user.tenantId }, { projection: { outcome: 1, status: 1 } });
        if (!v) return NextResponse.json({ error: 'Not found.' }, { status: 404 });

        const by = { userId: String(user.sub || ''), name: user.name || user.username || '' };
        const now = new Date();
        const set = {};
        const unset = {};
        if ('officeNote' in body) {
            const note = sanitizeNotes(body.officeNote).slice(0, OFFICE_NOTE_MAX);
            if (note) set.office = { note, by, at: now };
            else unset.office = '';
        }
        const isFollowUp = v.status === 'completed' && v.outcome === 'follow_up';
        if ('nextFollowUp' in body || 'followUpClosed' in body) {
            if (!isFollowUp) return NextResponse.json({ error: 'Only a visit that ended in "Follow-up needed" has a follow-up.' }, { status: 400 });
        }
        if ('nextFollowUp' in body) {
            if (body.nextFollowUp === null || body.nextFollowUp === '') set.nextFollowUp = null;
            else if (isDayKey(body.nextFollowUp)) set.nextFollowUp = body.nextFollowUp;
            else return NextResponse.json({ error: 'Choose a date.' }, { status: 400 });
            set.followUpSetBy = { ...by, at: now };
        }
        if ('followUpClosed' in body) {
            if (body.followUpClosed === true) set.followUpClosed = { at: now, by };
            else unset.followUpClosed = '';
        }
        if (!Object.keys(set).length && !Object.keys(unset).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
        set.updatedAt = now;
        await db.collection(VISITS).updateOne(
            { _id: v._id, tenantId: user.tenantId },
            { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        );
        const after = await db.collection(VISITS).findOne({ _id: v._id, tenantId: user.tenantId });
        return NextResponse.json({ success: true, visit: officeVisit(after) });
    } catch (err) {
        return NextResponse.json({ error: safeCloudError(err, 'PATCH /api/cloud/erp/field/visits/[id]') }, { status: 500 });
    }
}
