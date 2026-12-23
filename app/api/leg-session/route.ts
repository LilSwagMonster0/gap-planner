import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { readMemory, writeMemory } from "@/lib/agents/memory";

// Find-or-create a per-leg ChatSession. Each top-level leg has its own
// persistent session so the deep-dive thread is preserved across visits.
// Scoped to the active trip — the same leg id across trips is impossible
// (cuids are globally unique) but we also verify the leg belongs to the
// active trip before issuing a session, so a member can't probe legs they
// don't own.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const legId = url.searchParams.get("legId");
  if (!legId) {
    return NextResponse.json({ error: "legId required" }, { status: 400 });
  }
  const trip = await getActiveTrip();
  const leg = await prisma.location.findUnique({ where: { id: legId } });
  if (!leg) return NextResponse.json({ error: "leg not found" }, { status: 404 });
  if (leg.tripId !== trip.id) {
    return NextResponse.json({ error: "out of scope" }, { status: 403 });
  }

  const memKey = `leg:${legId}:session_id`;
  const existing = (await readMemory("trip", memKey)) as string | null;

  if (existing) {
    const s = await prisma.chatSession.findUnique({ where: { id: existing } });
    // Belt-and-braces: only reuse a session that also matches this trip.
    if (s && (!s.tripId || s.tripId === trip.id)) {
      return NextResponse.json({ sessionId: s.id, leg: { id: leg.id, name: leg.name } });
    }
    // Fall through to recreate if the row was deleted or belongs elsewhere.
  }

  const created = await prisma.chatSession.create({
    data: { title: `${leg.name} deep dive`, tripId: trip.id },
  });
  await writeMemory("trip", memKey, created.id);
  return NextResponse.json({ sessionId: created.id, leg: { id: leg.id, name: leg.name } });
}
