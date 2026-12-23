import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { assertTripScope } from "@/lib/scope-guard";
import { withApiErrors } from "@/lib/api-errors";

export const PATCH = withApiErrors(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const err = await assertTripScope("pick", id);
  if (err) return err;
  const body = await req.json().catch(() => ({}));
  const data: any = {};
  if (typeof body.archived === "boolean") data.archived = body.archived;
  if (typeof body.locationId === "string" || body.locationId === null) data.locationId = body.locationId;
  if (typeof body.priceUsd === "number" || body.priceUsd === null) data.priceUsd = body.priceUsd;
  const pick = await prisma.pick.update({ where: { id }, data });
  return NextResponse.json({ pick });
});

export const DELETE = withApiErrors(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const err = await assertTripScope("pick", id);
  if (err) return err;
  const pick = await prisma.pick.findUnique({ where: { id } });
  if (!pick) return NextResponse.json({ ok: true });
  // Also delete the companion task if it exists.
  if (pick.taskId) {
    await prisma.task.delete({ where: { id: pick.taskId } }).catch(() => {});
  }
  await prisma.pick.delete({ where: { id } });
  return NextResponse.json({ ok: true });
});
