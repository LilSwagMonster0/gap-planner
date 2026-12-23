import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { assertTripScope } from "@/lib/scope-guard";
import { z } from "zod";
import { TaskCategory, Priority, TaskStatus } from "@/lib/types";
import { withApiErrors } from "@/lib/api-errors";

const Patch = z.object({
  category: z.enum(TaskCategory).optional(),
  title: z.string().optional(),
  notes: z.string().nullable().optional(),
  priority: z.enum(Priority).optional(),
  status: z.enum(TaskStatus).optional(),
  dueDate: z.string().nullable().optional(),
  locationId: z.string().nullable().optional(),
});

export const PATCH = withApiErrors(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("task", id);
  if (err) return err;
  const parsed = Patch.parse(await req.json());
  const data: Record<string, unknown> = { ...parsed };
  if (parsed.dueDate !== undefined)
    data.dueDate = parsed.dueDate ? new Date(parsed.dueDate) : null;
  const updated = await prisma.task.update({ where: { id }, data });
  return NextResponse.json(updated);
});

export const DELETE = withApiErrors(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const err = await assertTripScope("task", id);
  if (err) return err;
  // Pick.taskId is a free String (no FK), so a Task delete leaves dangling
  // pointers from any companion Pick. Null those first so the gallery's
  // "saved" state stays consistent.
  await prisma.pick.updateMany({ where: { taskId: id }, data: { taskId: null } });
  await prisma.task.delete({ where: { id } });
  return NextResponse.json({ ok: true });
});
