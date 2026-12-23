import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { maybeAutoSweep } from "@/lib/agents/sweep";

export async function GET(req: Request) {
  // The InsightsBell polls this on app load (and every 30s). Piggyback the
  // once-per-24h automatic Compass sweep here — fire-and-forget, throttled
  // in-process to a 10-min check cadence, bounded by the 24h Memory guard.
  // Never blocks or breaks the read below.
  maybeAutoSweep();

  const url = new URL(req.url);
  const locationId = url.searchParams.get("locationId");
  const trip = await getActiveTrip();
  const where: any = { tripId: trip.id, dismissed: false };
  if (locationId) where.locationId = locationId;
  const insights = await prisma.insight.findMany({
    where,
    orderBy: [{ severity: "desc" }, { createdAt: "desc" }],
  });
  return NextResponse.json({ insights });
}
