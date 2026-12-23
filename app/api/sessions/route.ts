import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

export async function GET() {
  const trip = await getActiveTrip();
  const sessions = await prisma.chatSession.findMany({
    where: { archived: false, tripId: trip.id },
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { messages: true } } },
  });
  return NextResponse.json(sessions);
}

export async function POST(req: Request) {
  const trip = await getActiveTrip();
  const body = await req.json().catch(() => ({}));
  const created = await prisma.chatSession.create({
    data: { title: body.title || "New session", tripId: trip.id },
  });
  return NextResponse.json(created, { status: 201 });
}
