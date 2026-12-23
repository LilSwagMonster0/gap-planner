import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip, getTripContext, listTrips, setActiveTrip } from "@/lib/active-trip";

// GET /api/trips — list every trip with location/task counts so the picker can
// show a quick summary line. In member mode, the response is filtered to the
// single trip the visitor has access to.
export async function GET() {
  const ctx = await getTripContext();
  if (ctx.isMember) {
    // Just return their one trip wrapped in the same response shape.
    const [stops, taskCount] = await Promise.all([
      prisma.location.count({ where: { tripId: ctx.trip.id, parentId: null } }),
      prisma.task.count({ where: { tripId: ctx.trip.id } }),
    ]);
    return NextResponse.json({
      activeTripId: ctx.trip.id,
      trips: [{ ...ctx.trip, stopCount: stops, taskCount }],
    });
  }
  const [trips, active] = await Promise.all([listTrips(), getActiveTrip()]);
  const ids = trips.map((t) => t.id);
  const [locationCounts, taskCounts] = await Promise.all([
    prisma.location.groupBy({
      by: ["tripId"],
      where: { tripId: { in: ids }, parentId: null },
      _count: { _all: true },
    }),
    prisma.task.groupBy({
      by: ["tripId"],
      where: { tripId: { in: ids } },
      _count: { _all: true },
    }),
  ]);
  const locByTrip = new Map(locationCounts.map((r) => [r.tripId, r._count._all]));
  const taskByTrip = new Map(taskCounts.map((r) => [r.tripId, r._count._all]));
  return NextResponse.json({
    activeTripId: active.id,
    trips: trips.map((t) => ({
      ...t,
      stopCount: locByTrip.get(t.id) ?? 0,
      taskCount: taskByTrip.get(t.id) ?? 0,
    })),
  });
}

// POST /api/trips — create a new trip and immediately make it active. Owner
// only; members can't open new trips on the owner's account.
export async function POST(req: Request) {
  const ctx = await getTripContext();
  if (ctx.isMember) return NextResponse.json({ error: "owner-only" }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "New Trip";
  const startDate = body.startDate ? new Date(body.startDate) : new Date();
  const endDate = body.endDate
    ? new Date(body.endDate)
    : new Date(startDate.getTime() + 7 * 86_400_000);
  const budgetUsd = typeof body.budgetUsd === "number" ? body.budgetUsd : null;
  const notes = typeof body.notes === "string" ? body.notes : null;
  const seedNotes = typeof body.seedNotes === "string" && body.seedNotes.trim()
    ? body.seedNotes.trim().slice(0, 50_000)
    : null;

  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return NextResponse.json({ error: "invalid dates" }, { status: 400 });
  }
  if (endDate.getTime() < startDate.getTime()) {
    return NextResponse.json({ error: "endDate before startDate" }, { status: 400 });
  }

  const trip = await prisma.trip.create({
    data: { name, startDate, endDate, budgetUsd, notes, seedNotes },
  });
  await setActiveTrip(trip.id);
  return NextResponse.json(trip, { status: 201 });
}
