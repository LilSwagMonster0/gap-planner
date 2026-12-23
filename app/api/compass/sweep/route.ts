// POST /api/compass/sweep — run Compass's proactive needs sweep on demand
// (needs checklist → tasks, zigzag check → route insight, activity scout →
// Picks). GET reports last-run status so the client can show "swept 3h ago"
// and decide whether an auto-run is due.
//
// Deterministic + Tavily only — never spends Claude usage. The 24h cooldown
// lives in trip Memory (needs_sweep:last_run); pass { force: true } to
// override from the explicit UI affordance.

import { NextResponse } from "next/server";
import { withApiErrors } from "@/lib/api-errors";
import { runCompassSweep, sweepStatus } from "@/lib/agents/sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApiErrors(async () => {
  return NextResponse.json(await sweepStatus());
});

export const POST = withApiErrors(async (req: Request) => {
  const body = await req.json().catch(() => ({}));
  const force = body?.force === true;
  const result = await runCompassSweep({ force });
  return NextResponse.json(result);
});
