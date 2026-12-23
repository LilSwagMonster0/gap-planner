import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getTripContext } from "@/lib/active-trip";
import { OWNER_EMAIL, OWNER_NAME } from "@/lib/owner";

type Ctx = { params: Promise<{ id: string }> };

// Public roster for a trip — owner + every non-revoked member, returned
// as plain { email, name } pairs with NO tokens. Anyone who can see the
// trip (owner or any member of the trip) gets the roster so the team
// checkoff UI can render each person's row + their per-task progress.
//
// This is distinct from /api/trips/[id]/members which is owner-only and
// exposes invite tokens. Never merge them — leaking tokens to members
// would let any member impersonate any other member.

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const ctx = await getTripContext();
  // Members can only see the roster of THEIR trip. Owner can see any roster.
  if (ctx.isMember && ctx.trip.id !== id) {
    return NextResponse.json({ error: "out of scope" }, { status: 403 });
  }

  const trip = await prisma.trip.findUnique({ where: { id } });
  if (!trip) return NextResponse.json({ error: "trip not found" }, { status: 404 });

  const members = await prisma.tripMember.findMany({
    where: { tripId: id, revoked: false },
    orderBy: { addedAt: "asc" },
    select: { id: true, email: true, addedAt: true },
  });

  const roster = [
    { email: OWNER_EMAIL, name: OWNER_NAME, isOwner: true },
    ...members.map((m) => ({
      email: m.email,
      name: m.email.split("@")[0],
      isOwner: false,
    })),
  ];

  return NextResponse.json({ roster });
}
