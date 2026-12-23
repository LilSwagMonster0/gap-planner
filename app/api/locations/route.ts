import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { resequenceSiblingsByDate } from "@/lib/date-order";
import { z } from "zod";
import { LocationStatus } from "@/lib/types";

const Create = z.object({
  name: z.string().min(1),
  countryCode: z.string().min(2).max(2),
  lat: z.number(),
  lng: z.number(),
  arrivalDate: z.string().optional().nullable(),
  departureDate: z.string().optional().nullable(),
  parentId: z.string().optional().nullable(),
  status: z.enum(LocationStatus).optional(),
  description: z.string().optional().nullable(),
});

export async function GET() {
  const trip = await getActiveTrip();
  const locations = await prisma.location.findMany({
    where: { tripId: trip.id },
    orderBy: [{ parentId: "asc" }, { orderIndex: "asc" }],
  });
  return NextResponse.json(locations);
}

export async function POST(req: Request) {
  const body = await req.json();
  const parsed = Create.parse(body);
  const trip = await getActiveTrip();

  // Append at end of order-index for the level (top-level vs sub).
  const max = await prisma.location.aggregate({
    where: { tripId: trip.id, parentId: parsed.parentId ?? null },
    _max: { orderIndex: true },
  });
  const orderIndex = (max._max.orderIndex ?? -1) + 1;

  const created = await prisma.location.create({
    data: {
      tripId: trip.id,
      name: parsed.name,
      countryCode: parsed.countryCode.toUpperCase(),
      lat: parsed.lat,
      lng: parsed.lng,
      arrivalDate: parsed.arrivalDate ? new Date(parsed.arrivalDate) : null,
      departureDate: parsed.departureDate ? new Date(parsed.departureDate) : null,
      parentId: parsed.parentId ?? null,
      status: parsed.status ?? "PLANNED",
      description: parsed.description ?? null,
      orderIndex,
    },
  });
  // Keep the storyboard chronological — a dated stop added late shouldn't
  // land at the end of the strip. See lib/date-order.ts.
  if (created.arrivalDate || created.departureDate) {
    await resequenceSiblingsByDate(trip.id, created.parentId);
  }
  return NextResponse.json(created, { status: 201 });
}
