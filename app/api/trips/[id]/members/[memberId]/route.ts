import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getTripContext } from "@/lib/active-trip";
import { changeOwnedMember } from "@/lib/trip-management";
import { readSolisBody, solisRoute } from "@/lib/solis-route";
import { withApiErrors } from "@/lib/api-errors";

type Ctx = { params: Promise<{ id: string; memberId: string }> };

async function ownerOnly(): Promise<NextResponse | null> {
  const ctx = await getTripContext();
  if (ctx.isMember) {
    return NextResponse.json({ error: "owner-only endpoint" }, { status: 403 });
  }
  return null;
}

// DELETE — revoke (soft delete). Sets revoked=true so the existing invite
// link stops working. We don't hard-delete the row so the audit trail stays.
export const DELETE = withApiErrors(async (req: Request, { params }: Ctx) => {
  const { memberId, id } = await params;
  if (req.headers.has('authorization')) return solisRoute(req, () => changeOwnedMember(id, memberId, 'revoke', Object.fromEntries(new URL(req.url).searchParams)));
  const guard = await ownerOnly();
  if (guard) return guard;
  return NextResponse.json(await changeOwnedMember(id, memberId, 'revoke'));
});

// PATCH — currently supports token rotation only. Useful if the owner thinks
// a link leaked. Body: { rotate: true }.
export const PATCH = withApiErrors(async (req: Request, { params }: Ctx) => {
  const { memberId, id } = await params;
  if (req.headers.has('authorization')) return solisRoute(req, async () => changeOwnedMember(id, memberId, 'rotate', await readSolisBody(req)));
  const guard = await ownerOnly();
  if (guard) return guard;
  const body = await req.json().catch(() => ({}));
  if (body.rotate === true) {
    await changeOwnedMember(id, memberId, 'rotate');
    const updated = await prisma.tripMember.findUnique({ where: { id: memberId } });
    return NextResponse.json({ member: updated });
  }
  return NextResponse.json({ error: "nothing to do" }, { status: 400 });
});
