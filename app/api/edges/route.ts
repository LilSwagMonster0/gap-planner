import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { z } from "zod";
import { EdgeStatus, TransitOptionSchema } from "@/lib/types";
import { withApiErrors } from "@/lib/api-errors";

const Create = z.object({
  fromLocationId: z.string(),
  toLocationId: z.string(),
  modes: z.array(TransitOptionSchema),
  preferredMode: z.string().optional(),
  bookingStatus: z.enum(EdgeStatus).optional(),
});

export async function GET() {
  const trip = await getActiveTrip();
  const edges = await prisma.edge.findMany({ where: { tripId: trip.id } });
  return NextResponse.json(edges);
}

export const POST = withApiErrors(async (req: Request) => {
  const body = await req.json();
  const parsed = Create.parse(body);
  const trip = await getActiveTrip();
  const created = await prisma.edge.create({
    data: {
      tripId: trip.id,
      fromLocationId: parsed.fromLocationId,
      toLocationId: parsed.toLocationId,
      modes: JSON.stringify(parsed.modes),
      preferredMode: parsed.preferredMode,
      bookingStatus: parsed.bookingStatus ?? "UNPLANNED",
    },
  });
  return NextResponse.json(created, { status: 201 });
});
