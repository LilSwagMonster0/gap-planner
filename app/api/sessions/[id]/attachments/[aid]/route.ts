import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

type Ctx = { params: Promise<{ id: string; aid: string }> };

async function loadOwnSession(sessionId: string) {
  const trip = await getActiveTrip();
  const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
  if (!session) return { error: NextResponse.json({ error: "session not found" }, { status: 404 }) };
  if (session.tripId && session.tripId !== trip.id) {
    return { error: NextResponse.json({ error: "out of scope" }, { status: 403 }) };
  }
  return { session };
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { id, aid } = await params;
  const own = await loadOwnSession(id);
  if (own.error) return own.error;
  const row = await prisma.attachment.findUnique({ where: { id: aid } });
  if (!row || row.sessionId !== id) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  await prisma.attachment.delete({ where: { id: aid } });
  if (row.storagePath) {
    await fs.unlink(row.storagePath).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
