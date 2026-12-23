import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getTripContext } from "@/lib/active-trip";
import { startCompassRun } from "@/lib/agents/chat-runner";

type Ctx = { params: Promise<{ id: string }> };

// Wrapper that turns the owner's freeform plan notes into a Compass turn.
// Compass already accepts arbitrary instructions in the first user message —
// system prompt extensions would be cleaner but require threading through
// chat-runner. This way, deep-start mode is just a structured user prompt
// the agent picks up and acts on with its existing tools + thinking budget.
function buildDeepStartPrompt(args: {
  notes: string;
  tripName: string;
  startDate: Date;
  endDate: Date;
  budgetUsd: number | null;
}): string {
  const startStr = args.startDate.toISOString().slice(0, 10);
  const endStr = args.endDate.toISOString().slice(0, 10);
  const days = Math.max(
    1,
    Math.round((args.endDate.getTime() - args.startDate.getTime()) / 86_400_000),
  );
  const budgetLine = args.budgetUsd != null
    ? `$${args.budgetUsd.toLocaleString()} target`
    : "no budget set";

  return `[DEEP_START — the owner just created a new trip and pasted his plan notes below. Your job: turn those notes into a fully wired-up trip plan in the app.

TRIP: "${args.tripName}" · ${startStr} → ${endStr} (${days} days) · ${budgetLine}

WHAT TO PRODUCE — don't stop until all of these exist:
1. Stops on the map. Use add_location for every place the owner mentioned. Geocode by name if lat/lng isn't given. Set arrival/departure dates if his notes imply them; otherwise leave dates empty and we'll fill them later. If a country has multiple cities, use parent_id to nest them.
2. Transit edges between sequential stops. Use add_edge with at least one mode each (flight/bus/train/ferry/drive). For flight legs, call query_sky to get a real price estimate, then add the edge with that cost.
3. Tasks. For each leg create: visa task (if needed), booking tasks for stays, and any prep tasks his notes call out (vaccines, gear, docs). Use realistic priorities (P0 hard-deadline, P1 important, P2 nice-to-have).
4. Budget. If the owner set a target, set_trip_budget to confirm it. Either way, set predicted_lodging_usd_per_night and predicted_daily_usd on each leg based on country cost-of-living — use Scout if you don't already know the number.
5. A short summary in your reply: leg count, total transit cost, where you assumed things, and any question you couldn't resolve.

RESEARCH STANCE — take your time:
- Use query_scout liberally for facts you don't know (visa rules, weather windows, costs, transit options between specific cities). Never guess on visas or fares.
- Use query_sky for flight pricing on any flight edge. Use the haversine fallback if Amadeus is down.
- Think between tool calls — the budget is generous, use it. Better to spend 10 rounds and produce a clean plan than 3 rounds and a sparse one.

ASK ONLY WHEN GENUINELY BLOCKED:
- Default to reasonable assumptions and state them in your final summary.
- If something is genuinely ambiguous (e.g., "Brazil — maybe Rio maybe Salvador" with no signal which), pick one with a clear reason and flag it as something to revisit.
- Real questions go inline near the end with a clear prompt like "Question: <thing>". Don't ask more than 2-3 across the whole turn.

TRUTH DISCIPLINE:
- Never invent flight numbers, prices, or visa specifics. If Scout/Sky didn't return it as structured data, you don't have it — say so.
- If a tool fails, retry once with a tweaked input; if it still fails, note it and move on.

NOTES FROM CAMERON — read carefully:

${args.notes}

GO. When you're done, tell me what you built and what's left.]`;
}

export async function POST(_req: Request, { params }: Ctx) {
  const ctx = await getTripContext();
  const { id } = await params;
  // Members can deep-start their own trip; useful if a buddy was invited
  // before Compass had finished and wants to nudge it to re-plan a leg.
  if (ctx.isMember && ctx.trip.id !== id) {
    return NextResponse.json({ error: "out of scope" }, { status: 403 });
  }

  const trip = await prisma.trip.findUnique({ where: { id } });
  if (!trip) return NextResponse.json({ error: "trip not found" }, { status: 404 });
  const notes = (trip.seedNotes ?? "").trim();
  if (!notes) {
    return NextResponse.json(
      { error: "no seedNotes on this trip — nothing to plan from" },
      { status: 400 },
    );
  }

  // Switch the active trip so Compass's getActiveTrip() lookups inside its
  // tools target THIS trip's locations/tasks/edges. Skips when the visitor
  // is a member (they're already locked to this trip via cookie).
  if (!ctx.isMember && ctx.trip.id !== id) {
    const { setActiveTrip } = await import("@/lib/active-trip");
    await setActiveTrip(id);
  }

  const session = await prisma.chatSession.create({
    data: {
      title: `Deep-start: ${trip.name}`.slice(0, 60),
      tripId: trip.id,
    },
  });

  const prompt = buildDeepStartPrompt({
    notes,
    tripName: trip.name,
    startDate: trip.startDate,
    endDate: trip.endDate,
    budgetUsd: trip.budgetUsd,
  });

  // startCompassRun persists the user message + spawns the agent loop in
  // the background. The HTTP client doesn't need to stream it — the chat
  // page will pick up the in-flight run when the owner lands on /chat.
  try {
    const { assistantMsgId } = await startCompassRun({
      sessionId: session.id,
      userMessage: prompt,
      // Same owner contract as /api/chat: a co-pilot carries their member
      // identity (Compass's member framing + herd capture C2d16's owner
      // marker); the owner (no member cookie) is null.
      member: ctx.isMember ? { email: ctx.memberEmail, id: ctx.memberId } : null,
    });
    return NextResponse.json({
      sessionId: session.id,
      assistantMsgId,
      tripId: id,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: String(e?.message || e) },
      { status: 500 },
    );
  }
}
