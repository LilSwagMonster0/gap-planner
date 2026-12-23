import { NextResponse } from "next/server";
import { getActiveTrip, getTripContext, setActiveTrip } from "@/lib/active-trip";

export async function GET() {
  const trip = await getActiveTrip();
  return NextResponse.json(trip);
}

// POST /api/trips/active { id } — switch active trip. Owner only.
export async function POST(req: Request) {
  const ctx = await getTripContext();
  if (ctx.isMember) return NextResponse.json({ error: "owner-only" }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const id = typeof body.id === "string" ? body.id : null;
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const trip = await setActiveTrip(id);
    return NextResponse.json(trip);
  } catch {
    return NextResponse.json({ error: "trip not found" }, { status: 404 });
  }
}
