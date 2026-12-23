import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { assertTripScope } from "@/lib/scope-guard";
import { z } from "zod";
import { EdgeStatus, TransitOptionSchema } from "@/lib/types";
import { withApiErrors } from "@/lib/api-errors";

const Patch = z.object({
  modes: z.array(TransitOptionSchema).optional(),
  preferredMode: z.string().nullable().optional(),
  bookingStatus: z.enum(EdgeStatus).optional(),
  flightHistory: z.string().nullable().optional(),
});

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const err = await assertTripScope("edge", id);
  if (err) return err;
  const edge = await prisma.edge.findUnique({ where: { id } });
  if (!edge) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(edge);
}

export const PATCH = withApiErrors(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("edge", id);
  if (err) return err;
  const parsed = Patch.parse(await req.json());
  const data: Record<string, unknown> = {};
  if (parsed.modes) data.modes = JSON.stringify(parsed.modes);
  if (parsed.preferredMode !== undefined) data.preferredMode = parsed.preferredMode;
  if (parsed.bookingStatus) data.bookingStatus = parsed.bookingStatus;
  if (parsed.flightHistory !== undefined) data.flightHistory = parsed.flightHistory;
  const updated = await prisma.edge.update({ where: { id }, data });
  return NextResponse.json(updated);
});

export const DELETE = withApiErrors(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("edge", id);
  if (err) return err;
  await prisma.edge.delete({ where: { id } });
  return NextResponse.json({ ok: true });
});
