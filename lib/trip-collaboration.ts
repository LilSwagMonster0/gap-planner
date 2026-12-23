import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { generateMemberToken } from '@/lib/active-trip';
import { inviteUrl } from '@/lib/public-url';
import { snapshot, TripConflict, TripInvalid, TripMissing } from '@/lib/solis-trip';

const identity = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const email = z.string().trim().toLowerCase().max(254).regex(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/);
const timing = { maxWait: 10_000, timeout: 20_000 };

function accessLink(tripId: string, member: { id: string; email: string; token: string }, accessRevision: string) {
  const url = new URL(inviteUrl(member.token));
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new TripInvalid('The public Gap address is not configured for sharing links.');
  return { tripId, memberId: member.id, email: member.email, accessRevision, inviteUrl: url.href, notificationsSent: false };
}

/** Managed invitations create access only. This module has no email/message dependency. */
export async function inviteOwnedMember(tripId: string, input: unknown) {
  identity.parse(tripId);
  const review = z.object({ email, expectedFingerprint: fingerprint }).strict().parse(input);
  return prisma.$transaction(async tx => {
    const before = await snapshot(tx, tripId);
    if (before.fingerprint !== review.expectedFingerprint) throw new TripConflict('The trip changed after review. Refresh before creating an access link.');
    if (await tx.tripMember.findUnique({ where: { tripId_email: { tripId, email: review.email } } })) throw new TripConflict('This email already has a member record. Use its existing link or review rotate/restore access.');
    const member = await tx.tripMember.create({ data: { tripId, email: review.email, token: generateMemberToken(), role: 'editor' } });
    const after = await snapshot(tx, tripId), affected = after.members.find(row => row.id === member.id)!;
    const invitation = accessLink(tripId, member, affected.accessRevision), historyID = randomUUID();
    await tx.memory.create({ data: { namespace: `solis.history.${tripId}`, key: historyID, value: JSON.stringify({ source: 'solis', collection: 'members', operation: 'invite', recordId: member.id, beforeFingerprint: before.fingerprint, afterFingerprint: after.fingerprint, affected, notificationsSent: false }) } });
    return { ...after, ok: true, status: 'confirmed', collection: 'members', operation: 'invite', recordId: member.id, historyID, beforeFingerprint: before.fingerprint, notificationsSent: false, invitation };
  }, timing);
}

/** Owner-only route calls this explicitly; links never enter general trip snapshots/history. */
export async function readOwnedMemberLink(tripId: string, input: unknown) {
  identity.parse(tripId);
  const { member_id } = z.object({ member_id: identity }).strict().parse(input);
  return prisma.$transaction(async tx => {
    const graph = await snapshot(tx, tripId), member = await tx.tripMember.findUnique({ where: { id: member_id } });
    if (!member || member.tripId !== tripId) throw new TripMissing('Member not found in this trip.');
    if (member.revoked || member.role !== 'editor') throw new TripInvalid('This member has no supported active editor access.');
    return accessLink(tripId, member, graph.members.find(row => row.id === member.id)!.accessRevision);
  });
}

export async function assignOwnedTask(taskId: string, input: unknown) {
  identity.parse(taskId);
  const review = z.object({ tripId: identity, member_id: identity, expectedFingerprint: fingerprint }).strict().parse(input);
  return prisma.$transaction(async tx => {
    const before = await snapshot(tx, review.tripId);
    if (before.fingerprint !== review.expectedFingerprint) throw new TripConflict('The trip, task or member changed after review. Refresh before assigning this task.');
    const task = before.tasks.find(row => row.id === taskId), member = before.members.find(row => row.id === review.member_id);
    if (!task || !member) throw new TripMissing('Task and member must belong to the reviewed trip.');
    if (task.status === 'DONE') throw new TripInvalid('Choose an unfinished shared task.');
    if (member.revoked || member.role !== 'editor') throw new TripInvalid('Choose an invited member with active editor access.');
    if (task.assignments.some(row => row.byEmail === member.email)) throw new TripConflict('This member already has a task record. Their completion and payment details were kept.');
    const assignment = await tx.taskAssignment.create({ data: { taskId, byEmail: member.email } });
    const after = await snapshot(tx, review.tripId), historyID = randomUUID();
    await tx.memory.create({ data: { namespace: `solis.history.${review.tripId}`, key: historyID, value: JSON.stringify({ source: 'solis', collection: 'assignments', operation: 'assign', recordId: taskId, memberId: member.id, assignmentId: assignment.id, beforeFingerprint: before.fingerprint, afterFingerprint: after.fingerprint, affected: assignment, notificationsSent: false }) } });
    return { ...after, ok: true, status: 'confirmed', collection: 'assignments', operation: 'assign', recordId: taskId, memberId: member.id, assignmentId: assignment.id, historyID, beforeFingerprint: before.fingerprint, notificationsSent: false };
  }, timing);
}
