import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getTripContext } from "@/lib/active-trip";
import { deleteOwnedTrip } from "@/lib/trip-management";
import { solisRoute } from "@/lib/solis-route";
import { withApiErrors } from "@/lib/api-errors";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  const { id } = await params;
  // Members can edit their own trip's metadata (name/dates/budget/notes) —
  // that's "change whatever in that trip" per the spec — but cannot touch
  // any other trip.
  const ctx = await getTripContext();
  if (ctx.isMember && ctx.trip.id !== id) {
    return NextResponse.json({ error: "out of scope" }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim();
  if (body.startDate) {
    const d = new Date(body.startDate);
    if (Number.isNaN(d.getTime())) return NextResponse.json({ error: "invalid startDate" }, { status: 400 });
    data.startDate = d;
  }
  if (body.endDate) {
    const d = new Date(body.endDate);
    if (Number.isNaN(d.getTime())) return NextResponse.json({ error: "invalid endDate" }, { status: 400 });
    data.endDate = d;
  }
  if (body.budgetUsd === null || typeof body.budgetUsd === "number") data.budgetUsd = body.budgetUsd;
  if (typeof body.notes === "string") data.notes = body.notes;
  // seedNotes can be edited from DeepStartDialog (re-run / first-time on an
  // existing trip). Slice cap matches the POST route. Empty string is
  // allowed as an explicit clear.
  if (typeof body.seedNotes === "string") data.seedNotes = body.seedNotes.slice(0, 50_000);

  const exists = await prisma.trip.findUnique({ where: { id } });
  if (!exists) return NextResponse.json({ error: "not found" }, { status: 404 });

  const updated = await prisma.trip.update({ where: { id }, data });
  return NextResponse.json(updated);
}

export const DELETE = withApiErrors(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  if (req.headers.has('authorization')) return solisRoute(req, () => deleteOwnedTrip(id, Object.fromEntries(new URL(req.url).searchParams)));
  const ctx = await getTripContext();
  if (ctx.isMember) return NextResponse.json({ error: "owner-only" }, { status: 403 });
  return NextResponse.json(await deleteOwnedTrip(id));
});
