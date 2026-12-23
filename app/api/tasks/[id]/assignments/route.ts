import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { assertTripScope } from "@/lib/scope-guard";
import { getTripContext } from "@/lib/active-trip";
import { assignOwnedTask } from "@/lib/trip-collaboration";
import { readSolisBody, solisRoute } from "@/lib/solis-route";
import { OWNER_EMAIL, OWNER_NAME } from "@/lib/owner";

type Ctx = { params: Promise<{ id: string }> };

// Resolves who's making this call: a member via cookie, or the owner. Used
// to attribute checkoffs + payments to a specific person. byEmail is the
// stable identifier across sessions.
async function whoami() {
  const ctx = await getTripContext();
  if (ctx.isMember && ctx.memberEmail) {
    return { byEmail: ctx.memberEmail, byName: null, isOwner: false, ctx };
  }
  // Owner. Identity comes from OWNER_EMAIL / OWNER_NAME (see lib/owner.ts).
  return { byEmail: OWNER_EMAIL, byName: OWNER_NAME, isOwner: true, ctx };
}

// GET — list all assignments for a task.
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const err = await assertTripScope("task", id);
  if (err) return err;
  const rows = await prisma.taskAssignment.findMany({
    where: { taskId: id },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ assignments: rows });
}

// POST — upsert the caller's own assignment. Body: { done?: boolean, paidUsd?: number|null, byName?: string }
// Members can only edit their own row. Owner edits the owner row. Neither
// can edit each other.
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  if (req.headers.has('authorization')) return solisRoute(req, async () => assignOwnedTask(id, await readSolisBody(req)));
  const body = await req.json().catch(() => ({}));
  if (body && typeof body === 'object' && ['tripId', 'member_id', 'expectedFingerprint'].some(key => key in body)) return NextResponse.json({ error: 'An explicit Solis owner credential is required.' }, { status: 401 });
  const err = await assertTripScope("task", id);
  if (err) return err;
  const who = await whoami();

  const data: Record<string, unknown> = { byName: body.byName ?? who.byName };
  if (Object.prototype.hasOwnProperty.call(body, "done")) {
    data.completedAt = body.done ? new Date() : null;
  }
  if (Object.prototype.hasOwnProperty.call(body, "paidUsd")) {
    if (body.paidUsd === null) data.paidUsd = null;
    else if (typeof body.paidUsd === "number" && body.paidUsd >= 0) data.paidUsd = body.paidUsd;
    else return NextResponse.json({ error: "paidUsd must be a non-negative number or null" }, { status: 422 });
  }

  const row = await prisma.taskAssignment.upsert({
    where: { taskId_byEmail: { taskId: id, byEmail: who.byEmail } },
    create: {
      taskId: id,
      byEmail: who.byEmail,
      byName: who.byName ?? null,
      completedAt: data.completedAt as Date | null | undefined,
      paidUsd: data.paidUsd as number | null | undefined,
    },
    update: data,
  });
  return NextResponse.json({ assignment: row });
}
