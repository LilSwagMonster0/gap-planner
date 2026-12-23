import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { PickKind } from "@/lib/research";
import { withApiErrors } from "@/lib/api-errors";

const KINDS: PickKind[] = ["STAY", "TRANSIT", "FOOD", "ACTIVITY"];

export const GET = withApiErrors(async (req: Request) => {
  const url = new URL(req.url);
  const locationId = url.searchParams.get("locationId");
  const includeArchived = url.searchParams.get("archived") === "1";
  const trip = await getActiveTrip();

  const where: any = { tripId: trip.id };
  if (!includeArchived) where.archived = false;
  if (locationId) where.locationId = locationId;

  const picks = await prisma.pick.findMany({
    where,
    orderBy: [{ savedAt: "desc" }],
    include: { location: { include: { parent: true } } },
  });
  return NextResponse.json({ picks });
});

export const POST = withApiErrors(async (req: Request) => {
  const body = await req.json().catch(() => ({}));
  const kind = body.kind as PickKind;
  const title = (body.title || "").toString().slice(0, 200);
  const url = (body.url || "").toString();
  const summary = body.summary ? String(body.summary).slice(0, 500) : null;
  const photoUrl = body.photoUrl ? String(body.photoUrl) : null;
  const priceUsd = body.priceUsd != null ? Number(body.priceUsd) : null;
  const source = body.source ? String(body.source) : null;
  // Accept either `locationId` (city or leg) or the legacy `legId` alias the
  // older Compass tool was sending — both end up on Pick.locationId.
  const locationId = body.locationId
    ? String(body.locationId)
    : body.legId
    ? String(body.legId)
    : null;
  const createTask = body.createTask !== false; // default true

  // Distinct error messages so the client can show the right thing.
  if (!KINDS.includes(kind)) {
    return NextResponse.json(
      { error: "kind must be one of: STAY, TRANSIT, FOOD, ACTIVITY", got: kind },
      { status: 400 },
    );
  }
  if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });
  if (!url) return NextResponse.json({ error: "url is required" }, { status: 400 });

  const trip = await getActiveTrip();

  // Dedupe: same url + same location (or both null/trip-wide). The previous
  // version dropped locationId from the where clause when it was null, which
  // collapsed all leg-pinned picks of the same URL into one trip-wide row.
  const existing = await prisma.pick.findFirst({
    where: {
      tripId: trip.id,
      url,
      locationId: locationId ?? null,
      archived: false,
    },
  });
  if (existing) {
    return NextResponse.json({ pick: existing, deduped: true });
  }

  let taskId: string | null = null;
  if (createTask) {
    const verbByKind: Record<PickKind, string> = {
      STAY: "Book stay",
      TRANSIT: "Book transit",
      FOOD: "Try",
      ACTIVITY: "Do",
    };
    const categoryByKind: Record<PickKind, string> = {
      STAY: "HOSTEL",
      TRANSIT: "FLIGHT",
      FOOD: "MISC",
      ACTIVITY: "MISC",
    };
    const task = await prisma.task.create({
      data: {
        tripId: trip.id,
        locationId,
        category: categoryByKind[kind],
        title: `${verbByKind[kind]}: ${title}`.slice(0, 200),
        notes: [summary, url].filter(Boolean).join("\n\n"),
        status: "TODO",
        priority: "P2",
        costEstimateUsd: priceUsd,
      },
    });
    taskId = task.id;
  }

  const pick = await prisma.pick.create({
    data: {
      tripId: trip.id,
      locationId,
      kind,
      title,
      summary,
      url,
      photoUrl,
      priceUsd,
      source,
      taskId,
    },
  });

  return NextResponse.json({ pick });
});
