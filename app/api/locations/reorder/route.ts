import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { z } from "zod";
import { withApiErrors } from "@/lib/api-errors";

const Body = z.object({
  ids: z.array(z.string()),
  parentId: z.string().nullable().optional(),
});

// Reorder ONLY — set orderIndex 0..N for the given ids. We deliberately
// do not touch parentId here; that would silently re-parent everything
// (the caller doesn't always know to set it, and an omitted body field
// has previously orphaned every sub-city when a Storyboard drag fired).
//
// If the caller DOES explicitly include parentId in the body, we honour
// it — that's an intentional re-parent, not an accidental side-effect.
export const POST = withApiErrors(async (req: Request) => {
  const raw = await req.json();
  const parsed = Body.parse(raw);
  if (parsed.ids.length === 0) {
    return NextResponse.json({ ok: true, reordered: 0 });
  }
  const explicitlySetParent = Object.prototype.hasOwnProperty.call(raw, "parentId");
  await prisma.$transaction(
    parsed.ids.map((id, i) =>
      prisma.location.update({
        where: { id },
        data: explicitlySetParent
          ? { orderIndex: i, parentId: parsed.parentId ?? null }
          : { orderIndex: i },
      })
    )
  );
  return NextResponse.json({ ok: true, reordered: parsed.ids.length });
});
