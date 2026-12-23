import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { assertTripScope } from "@/lib/scope-guard";
import { withApiErrors } from "@/lib/api-errors";

export const PATCH = withApiErrors(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("insight", id);
  if (err) return err;
  const body = await req.json().catch(() => ({}));
  const updated = await prisma.insight.update({
    where: { id },
    data: {
      dismissed: body.dismissed ?? undefined,
    },
  });
  return NextResponse.json(updated);
});

export const DELETE = withApiErrors(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("insight", id);
  if (err) return err;
  await prisma.insight.delete({ where: { id } });
  return NextResponse.json({ ok: true });
});
