import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { z } from "zod";
import { withApiErrors } from "@/lib/api-errors";

// Dedicated sub-location reorder. Requires parentId so we can be sure each
// id belongs to that parent before writing — defensive against accidentally
// reparenting top-level legs (which the original /api/locations/reorder
// route did until it was patched).
const Body = z.object({
  parentId: z.string(),
  ids: z.array(z.string()),
});

export const POST = withApiErrors(async (req: Request) => {
  const parsed = Body.parse(await req.json());
  // Verify the supplied ids are a *complete* reordering of parentId's
  // children — partial reorderings would leave duplicates/gaps in
  // orderIndex, which then renders cities in non-deterministic order.
  const allChildren = await prisma.location.findMany({
    where: { parentId: parsed.parentId },
    select: { id: true },
  });
  const childIds = new Set(allChildren.map((c) => c.id));
  const stray = parsed.ids.filter((id) => !childIds.has(id));
  if (stray.length > 0) {
    return NextResponse.json(
      { error: "ids contain locations that aren't children of parentId", stray },
      { status: 400 },
    );
  }
  if (parsed.ids.length !== childIds.size) {
    return NextResponse.json(
      { error: "ids must include every child of parentId", expected: childIds.size, got: parsed.ids.length },
      { status: 400 },
    );
  }
  await prisma.$transaction(
    parsed.ids.map((id, i) =>
      prisma.location.update({
        where: { id },
        data: { orderIndex: i },
      })
    )
  );
  return NextResponse.json({ ok: true });
});
