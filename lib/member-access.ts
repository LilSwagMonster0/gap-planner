import { prisma } from '@/lib/db';

export class MemberAccessDenied extends Error { status = 403; }

/** Every member request rechecks the source token; revocation and rotation apply to open sessions. */
export async function activeMember(token: string) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  const member = await prisma.tripMember.findUnique({ where: { token } });
  return member && !member.revoked ? member : null;
}
