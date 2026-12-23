import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { generateMemberToken } from '@/lib/active-trip';
import { snapshot, TripConflict, TripInvalid, TripMissing } from '@/lib/solis-trip';

const identity = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);

/** The existing owner routes and Solis share the same transaction and source rules. */
export async function deleteOwnedTrip(tripId: string, input?: unknown) {
  identity.parse(tripId);
  const review = input === undefined ? undefined : z.object({ expectedFingerprint: fingerprint, confirmName: z.string().min(1).max(500) }).strict().parse(input);
  return prisma.$transaction(async tx => {
    const before = await snapshot(tx, tripId);
    if (review && (review.expectedFingerprint !== before.fingerprint || review.confirmName !== before.trip.name)) throw new TripConflict('The trip changed after review. Refresh and confirm its exact name again.');
    const trips = await tx.trip.findMany({ orderBy: [{ startDate: 'asc' }, { id: 'asc' }] });
    if (trips.length <= 1) throw new TripInvalid('Cannot delete the only remaining trip.');
    const remaining = trips.filter(trip => trip.id !== tripId);
    const pointer = await tx.memory.findUnique({ where: { namespace_key: { namespace: 'app', key: 'activeTripId' } } });
    let activeId: unknown;
    try { activeId = JSON.parse(pointer?.value ?? 'null'); } catch { activeId = null; }
    const active = remaining.find(trip => trip.id === activeId) ?? remaining[0];
    await tx.trip.delete({ where: { id: tripId } }); // Existing Prisma cascades include chat records and members.
    await tx.insight.deleteMany({ where: { tripId } }); // Insights have no Prisma relation/cascade.
    const activeTripChanged = activeId !== active.id;
    if (activeTripChanged) await tx.memory.upsert({ where: { namespace_key: { namespace: 'app', key: 'activeTripId' } }, create: { namespace: 'app', key: 'activeTripId', value: JSON.stringify(active.id) }, update: { value: JSON.stringify(active.id) } });
    const historyID = randomUUID();
    await tx.memory.create({ data: { namespace: 'solis.trip-management', key: historyID, value: JSON.stringify({ operation: 'delete', tripId, name: before.trip.name, beforeFingerprint: before.fingerprint, irreversible: true, activeTripId: active.id }) } });
    return { ok: true, status: 'confirmed', operation: 'delete', deletedTripId: tripId, beforeFingerprint: before.fingerprint, historyID, irreversible: true, activeTripId: active.id, activeTripChanged, trips: remaining, replacement: await snapshot(tx, active.id) };
  }, { maxWait: 10_000, timeout: 20_000 });
}

export async function changeOwnedMember(tripId: string, memberId: string, operation: 'rotate' | 'revoke', input?: unknown) {
  identity.parse(tripId); identity.parse(memberId);
  const schema = operation === 'rotate' ? z.object({ expectedFingerprint: fingerprint, rotate: z.literal(true) }).strict() : z.object({ expectedFingerprint: fingerprint }).strict();
  const review = input === undefined ? undefined : schema.parse(input);
  return prisma.$transaction(async tx => {
    const before = await snapshot(tx, tripId);
    if (review && review.expectedFingerprint !== before.fingerprint) throw new TripConflict('The trip or member access changed after review. Refresh before approving a new action.');
    const member = before.members.find(row => row.id === memberId);
    if (!member) throw new TripMissing('Member not found in this trip.');
    await tx.tripMember.update({ where: { id: memberId }, data: operation === 'rotate' ? { token: generateMemberToken(), revoked: false } : { revoked: true } });
    const after = await snapshot(tx, tripId), historyID = randomUUID();
    await tx.memory.create({ data: { namespace: `solis.history.${tripId}`, key: historyID, value: JSON.stringify({ source: 'solis', collection: 'members', operation, recordId: memberId, beforeFingerprint: before.fingerprint, afterFingerprint: after.fingerprint, before: member, affected: after.members.find(row => row.id === memberId), notificationsSent: false }) } });
    return { ok: true, status: 'confirmed', collection: 'members', operation, recordId: memberId, historyID, notificationsSent: false, ...after };
  }, { maxWait: 10_000, timeout: 20_000 });
}
