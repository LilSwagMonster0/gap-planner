import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

// Verifies a by-id resource belongs to the currently active trip. Returns
// null on success, or a NextResponse with the appropriate error status to
// short-circuit the route.
//
// Use on every PATCH/DELETE/GET-by-id route for trip-scoped tables —
// without this, a request can mutate any row by guessing its id, even
// across trip boundaries (and across members).
type ScopedModel = "location" | "edge" | "task" | "pick" | "insight" | "tripMember";

export async function assertTripScope(model: ScopedModel, id: string): Promise<NextResponse | null> {
  const trip = await getActiveTrip();
  const row = await (prisma[model] as any).findUnique({ where: { id } });
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (row.tripId !== trip.id) {
    return NextResponse.json({ error: "out of scope" }, { status: 403 });
  }
  return null;
}
