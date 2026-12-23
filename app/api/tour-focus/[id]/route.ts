import { NextResponse } from "next/server";
import { buildTourFocus } from "@/lib/tour-focus-payload";

// User-driven tour focus: clicking a pin or a rail entry hits this endpoint
// and gets the same payload Compass returns from its tour_focus tool — minus
// the AI-written narration. The leg page swaps in the new payload so the
// hero card updates immediately without waiting for a chat round-trip.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const payload = await buildTourFocus(id);
  if ("error" in payload) return NextResponse.json(payload, { status: 404 });
  return NextResponse.json(payload);
}
