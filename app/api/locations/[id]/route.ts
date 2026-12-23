import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { assertTripScope } from "@/lib/scope-guard";
import { resequenceSiblingsByDate } from "@/lib/date-order";
import { z } from "zod";
import { LocationStatus } from "@/lib/types";
import { withApiErrors } from "@/lib/api-errors";

const Patch = z.object({
  name: z.string().optional(),
  countryCode: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  arrivalDate: z.string().nullable().optional(),
  departureDate: z.string().nullable().optional(),
  status: z.enum(LocationStatus).optional(),
  description: z.string().nullable().optional(),
  orderIndex: z.number().optional(),
  hostelLinks: z.string().nullable().optional(),
  workawayLinks: z.string().nullable().optional(),
  photos: z.string().nullable().optional(),
  weatherSummary: z.string().nullable().optional(),
  visaNote: z.string().nullable().optional(),
  foodCostNote: z.string().nullable().optional(),
});

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const err = await assertTripScope("location", id);
  if (err) return err;
  const loc = await prisma.location.findUnique({
    where: { id },
    include: { children: true, tasks: true },
  });
  if (!loc) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(loc);
}

export const PATCH = withApiErrors(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("location", id);
  if (err) return err;
  const body = await req.json();
  const parsed = Patch.parse(body);
  const data: Record<string, unknown> = { ...parsed };
  if (parsed.arrivalDate !== undefined)
    data.arrivalDate = parsed.arrivalDate ? new Date(parsed.arrivalDate) : null;
  if (parsed.departureDate !== undefined)
    data.departureDate = parsed.departureDate ? new Date(parsed.departureDate) : null;
  if (parsed.countryCode) data.countryCode = parsed.countryCode.toUpperCase();
  const updated = await prisma.location.update({ where: { id }, data });
  // Dates changed → re-sort this level so the storyboard stays chronological.
  // Skipped when the caller set orderIndex explicitly (that's a manual drag).
  if (
    parsed.orderIndex === undefined &&
    (parsed.arrivalDate !== undefined || parsed.departureDate !== undefined)
  ) {
    await resequenceSiblingsByDate(updated.tripId, updated.parentId);
  }
  return NextResponse.json(updated);
});

export const DELETE = withApiErrors(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("location", id);
  if (err) return err;
  // Soft delete = set status DROPPED so history is preserved. Cascade to
  // children so sub-cities don't keep rendering on the map and counting in
  // the budget after the parent country is dropped.
  const [updated] = await prisma.$transaction([
    prisma.location.update({ where: { id }, data: { status: "DROPPED" } }),
    prisma.location.updateMany({ where: { parentId: id }, data: { status: "DROPPED" } }),
  ]);
  return NextResponse.json(updated);
});
