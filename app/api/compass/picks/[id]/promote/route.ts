// POST /api/compass/picks/[id]/promote — turn a saved Pick into a Task.
//
// Compass's activity scout saves ACTIVITY picks WITHOUT companion tasks
// (the owner curates on the Research tab). This endpoint is the promotion:
// it creates the properly-categorized task (or links an existing one with
// the same title/location — never a duplicate) and stamps pick.taskId.
// Mirrors the verb/category mapping used by POST /api/picks at save time.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { assertTripScope } from "@/lib/scope-guard";
import { withApiErrors } from "@/lib/api-errors";
import { normalizePickTaskTitle, pickTaskFields } from "@/lib/pick-task";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiErrors(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const err = await assertTripScope("pick", id);
  if (err) return err;

  const pick = await prisma.pick.findUnique({ where: { id } });
  if (!pick) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (pick.taskId) {
    const existing = await prisma.task.findUnique({ where: { id: pick.taskId } });
    if (existing) return NextResponse.json({ task: existing, alreadyPromoted: true });
  }

  const trip = await getActiveTrip();
  const fields = pickTaskFields(pick);

  // Same-title/same-location task (any status) → link it, don't duplicate.
  const scopeTasks = await prisma.task.findMany({
    where: { tripId: trip.id, locationId: pick.locationId ?? null },
    select: { id: true, title: true },
  });
  const dupe = scopeTasks.find((t) => normalizePickTaskTitle(t.title) === normalizePickTaskTitle(fields.title));

  const task = dupe
    ? await prisma.task.findUniqueOrThrow({ where: { id: dupe.id } })
    : await prisma.task.create({
        data: {
          tripId: trip.id,
          ...fields,
        },
      });

  await prisma.pick.update({ where: { id: pick.id }, data: { taskId: task.id } });
  return NextResponse.json({ task, pick: { ...pick, taskId: task.id }, deduped: !!dupe });
});
