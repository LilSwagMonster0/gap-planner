import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { runSky } from "@/lib/agents/sky";
import { safeJSON } from "@/lib/utils";
import type { FlightCheck } from "@/lib/types";

export async function POST(req: Request) {
  const body = await req.json();
  const {
    edgeId, origin, destination, dateRange,
    originLat, originLng, destLat, destLng,
    stops, include_airlines, exclude_airlines, cabin_class,
  } = body;
  const out = await runSky({
    origin, destination, dateRange,
    originLat, originLng, destLat, destLng,
    flexibilityDays: 3,
    stops, include_airlines, exclude_airlines, cabin_class,
  });
  const cheapest = out.options.length ? out.options.reduce((a, b) => (a.price_usd < b.price_usd ? a : b)) : null;
  if (!cheapest) {
    return NextResponse.json({ cheapest_usd: null, options: [], note: out.note });
  }

  // Persist to flightHistory for the edge.
  if (edgeId) {
    const edge = await prisma.edge.findUnique({ where: { id: edgeId } });
    if (edge) {
      const history = safeJSON<FlightCheck[]>(edge.flightHistory, []);
      history.push({
        checkedAt: new Date().toISOString(),
        lowestPriceUsd: cheapest.price_usd,
        providerLink: cheapest.booking_url,
      });
      await prisma.edge.update({
        where: { id: edgeId },
        data: { flightHistory: JSON.stringify(history.slice(-20)), bookingStatus: edge.bookingStatus === "UNPLANNED" ? "RESEARCHING" : edge.bookingStatus },
      });
    }
  }
  return NextResponse.json({ cheapest_usd: cheapest.price_usd, options: out.options, note: out.note });
}
