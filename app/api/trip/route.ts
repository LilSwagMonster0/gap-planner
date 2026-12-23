import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

// Returns the currently active trip plus its locations, edges, and a quick
// aggregate. Active-trip resolution lives in lib/active-trip.ts.
export async function GET() {
  const trip = await getActiveTrip();
  const locations = await prisma.location.findMany({
    where: { tripId: trip.id },
    orderBy: [{ parentId: "asc" }, { orderIndex: "asc" }],
  });
  const edges = await prisma.edge.findMany({
    where: { tripId: trip.id },
    orderBy: { id: "asc" },
  });
  return NextResponse.json({ trip, locations, edges });
}

export async function PATCH(req: Request) {
  const body = await req.json();
  const trip = await getActiveTrip();
  const updated = await prisma.trip.update({
    where: { id: trip.id },
    data: {
      name: body.name ?? undefined,
      startDate: body.startDate ? new Date(body.startDate) : undefined,
      endDate: body.endDate ? new Date(body.endDate) : undefined,
      budgetUsd: body.budgetUsd ?? undefined,
      notes: body.notes ?? undefined,
    },
  });
  return NextResponse.json(updated);
}
