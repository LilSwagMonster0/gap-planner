import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { withApiErrors } from "@/lib/api-errors";

// All session ops verify the session belongs to the active trip. Without
// this, a member or stray client could read/edit/delete sessions across
// trip boundaries by guessing ids.
async function loadOwnSession(id: string) {
  const trip = await getActiveTrip();
  const session = await prisma.chatSession.findUnique({ where: { id } });
  if (!session) return { error: NextResponse.json({ error: "not found" }, { status: 404 }) };
  if (session.tripId && session.tripId !== trip.id) {
    return { error: NextResponse.json({ error: "out of scope" }, { status: 403 }) };
  }
  return { session };
}

export const GET = withApiErrors(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const own = await loadOwnSession(id);
  if (own.error) return own.error;
  const session = await prisma.chatSession.findUnique({
    where: { id },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
  return NextResponse.json(session);
});

export const PATCH = withApiErrors(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const own = await loadOwnSession(id);
  if (own.error) return own.error;
  const body = await req.json();
  const updated = await prisma.chatSession.update({
    where: { id },
    data: {
      title: body.title ?? undefined,
      archived: body.archived ?? undefined,
    },
  });
  return NextResponse.json(updated);
});

export const DELETE = withApiErrors(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const own = await loadOwnSession(id);
  if (own.error) return own.error;
  await prisma.chatSession.delete({ where: { id } });
  return NextResponse.json({ ok: true });
});
