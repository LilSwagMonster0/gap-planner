// Server-driven tour runner. Replaces the LLM tour_focus path entirely so
// the walkthrough order is deterministic and follows the storyboard exactly.
//
// State lives on ChatSession.tourRun as JSON. /api/tour/start, /api/tour/next,
// and /api/tour/stop manipulate it. Each step inserts an ASSISTANT Message
// with a synthetic tour_focus tool call shape, which the deep-dive page's
// existing polling effect picks up and animates against.

import { prisma } from "@/lib/db";
import { buildTourFocus } from "@/lib/tour-focus-payload";
import { emitCognition } from "@/lib/agents/cognition-emit";

// herd capture C2d7a: a persisted tour message is Compass conversation that
// the owner saw, so it goes on the cognition bus as chat_out, like Compass's
// own replies in chat-runner. Best-effort and non-blocking: never awaited, a
// synchronous throw or a rejected/hung bridge cannot change the tour. Only
// called after message.create succeeded, with the persisted message id.
function emitTourMessage(opts: {
  sessionId: string;
  messageId: unknown;
  subject: string;
  body: string;
  meta: Record<string, unknown>;
}): void {
  try {
    if (typeof opts.messageId !== "string" || !opts.messageId) return;
    const pending = emitCognition({
      kind: "chat_out",
      agent: "compass-tour",
      surface: "gap_planner",
      thread_id: opts.sessionId,
      subject: opts.subject,
      body: opts.body.slice(0, 8000),
      ref_id: opts.messageId,
      meta: opts.meta,
    }) as unknown;
    if (pending && typeof (pending as Promise<void>).catch === "function") {
      (pending as Promise<void>).catch(() => {});
    }
  } catch {
    // Swallow: the bus is best-effort and must never change tour behaviour.
  }
}

export interface TourRun {
  legId: string;
  stops: string[];
  cursor: number;
  startedAt: string;
}

export function parseTourRun(raw: string | null | undefined): TourRun | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v.legId !== "string" || !Array.isArray(v.stops)) return null;
    return v as TourRun;
  } catch {
    return null;
  }
}

// Build the canonical stop ordering for a leg: country first, then sub-cities
// in EXACT storyboard order (orderIndex ASC). The storyboard is the source
// of truth — we sort here the same way the storyboard renders, so the tour
// follows the visual sequence the owner arranges. Dates are NOT used: undated
// cities or stale arrivalDates would otherwise scramble the order.
export async function buildStops(legId: string): Promise<string[]> {
  const leg = await prisma.location.findUnique({
    where: { id: legId },
    include: {
      children: {
        where: { status: { not: "DROPPED" } },
        orderBy: { orderIndex: "asc" },
      },
    },
  });
  if (!leg) return [];
  return [legId, ...leg.children.map((c) => c.id)];
}

// Best-effort short narration for a stop, no LLM. Templated from what we
// already have on the Location row. Keeps the hero card filled without
// adding a sub-call dependency.
function templateNarration(loc: {
  name: string;
  countryCode: string;
  parentId: string | null;
  arrivalDate: Date | null;
  departureDate: Date | null;
  description: string | null;
  visaNote: string | null;
  weatherSummary: string | null;
}, isCountry: boolean): string {
  const parts: string[] = [];
  if (isCountry) {
    parts.push(`${loc.name} — country overview.`);
  } else {
    parts.push(`${loc.name}.`);
  }
  if (loc.arrivalDate && loc.departureDate) {
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const ms = loc.departureDate.getTime() - loc.arrivalDate.getTime();
    const nights = Math.max(0, Math.round(ms / 86_400_000));
    parts.push(`${fmt(loc.arrivalDate)} → ${fmt(loc.departureDate)}${nights > 0 ? ` · ${nights} night${nights === 1 ? "" : "s"}` : ""}.`);
  }
  if (loc.description) parts.push(loc.description.slice(0, 200));
  else if (isCountry && loc.visaNote) parts.push(`Visa: ${loc.visaNote.slice(0, 120)}`);
  return parts.join(" ");
}

// Insert an ASSISTANT message that carries a tour_focus tool call. The
// deep-dive page's existing polling effect detects new tour_focus events
// in assistant messages and drives the camera + hero card.
async function insertTourMessage(opts: {
  sessionId: string;
  locationId: string;
  cursor: number;
  totalStops: number;
}): Promise<{ ok: true } | { error: string }> {
  const loc = await prisma.location.findUnique({
    where: { id: opts.locationId },
    include: { parent: true },
  });
  if (!loc) return { error: "location not found" };
  const isCountry = !loc.parentId;
  const narration = templateNarration(loc, isCountry);

  const payload = await buildTourFocus(opts.locationId, { narration });
  if ("error" in payload) return { error: payload.error };

  const stepLabel = `[${opts.cursor + 1}/${opts.totalStops}] `;
  const transition = opts.cursor === 0
    ? `${stepLabel}Tour begins. ${loc.name}.`
    : `${stepLabel}Now: ${loc.name}.`;

  const toolCall = {
    id: `tour_${Date.now()}_${opts.cursor}`,
    name: "tour_focus",
    input: { location_id: opts.locationId, narration },
    output: payload,
    status: "ok",
  };

  const created = await prisma.message.create({
    data: {
      sessionId: opts.sessionId,
      role: "ASSISTANT",
      agentName: "compass-tour",
      content: transition,
      toolCalls: JSON.stringify([toolCall]),
      streaming: false,
    },
  });
  // What the TourCard shows is the payload's narration.
  const shownNarration =
    typeof payload.narration === "string" && payload.narration ? payload.narration : narration;
  emitTourMessage({
    sessionId: opts.sessionId,
    messageId: created?.id,
    subject: "compass-tour-step",
    body: shownNarration ? `${transition}\n\n${shownNarration}` : transition,
    meta: {
      tour: "step",
      location_id: opts.locationId,
      step: opts.cursor + 1,
      total_stops: opts.totalStops,
    },
  });
  await prisma.chatSession.update({
    where: { id: opts.sessionId },
    data: { updatedAt: new Date() },
  });
  return { ok: true };
}

// Insert a user "next" cue and a small system note when the tour is over.
async function insertSummaryMessage(sessionId: string, body: string): Promise<void> {
  const created = await prisma.message.create({
    data: {
      sessionId,
      role: "ASSISTANT",
      agentName: "compass-tour",
      content: body,
      streaming: false,
    },
  });
  emitTourMessage({
    sessionId,
    messageId: created?.id,
    subject: "compass-tour-summary",
    body,
    meta: { tour: "summary" },
  });
  await prisma.chatSession.update({
    where: { id: sessionId },
    data: { updatedAt: new Date() },
  });
}

// Start (or restart) a tour. If preserveCursor and a tourRun is active,
// rebuild stops from the (possibly reordered) leg and try to keep cursor
// on the same location's new index. Otherwise start fresh from cursor 0
// and fire the first stop.
export async function startTour(opts: {
  sessionId: string;
  legId: string;
  preserveCursor?: boolean;
}): Promise<{ ok: true; cursor: number; stops: string[] } | { error: string }> {
  const stops = await buildStops(opts.legId);
  if (stops.length === 0) return { error: "leg has no stops" };

  const session = await prisma.chatSession.findUnique({ where: { id: opts.sessionId } });
  if (!session) return { error: "session not found" };

  let cursor = 0;
  if (opts.preserveCursor) {
    const existing = parseTourRun(session.tourRun);
    if (existing && existing.legId === opts.legId) {
      const currentLocId = existing.stops[existing.cursor];
      const newIdx = stops.indexOf(currentLocId);
      cursor = newIdx >= 0 ? newIdx : 0;
    }
  }

  const tourRun: TourRun = {
    legId: opts.legId,
    stops,
    cursor,
    startedAt: new Date().toISOString(),
  };
  await prisma.chatSession.update({
    where: { id: opts.sessionId },
    data: { tourRun: JSON.stringify(tourRun) },
  });

  // Fresh start fires the first stop. PreserveCursor (silent rebuild) doesn't.
  if (!opts.preserveCursor) {
    const r = await insertTourMessage({
      sessionId: opts.sessionId,
      locationId: stops[cursor],
      cursor,
      totalStops: stops.length,
    });
    if ("error" in r) return r;
  }

  return { ok: true, cursor, stops };
}

// Advance the tour by one stop. Clears tourRun + posts a wrap-up message
// when the cursor passes the last stop.
export async function advanceTour(sessionId: string): Promise<
  | { ok: true; cursor: number; locationId: string; done: false }
  | { ok: true; done: true }
  | { error: string }
> {
  const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
  if (!session) return { error: "session not found" };
  const tourRun = parseTourRun(session.tourRun);
  if (!tourRun) return { error: "no active tour" };

  const nextCursor = tourRun.cursor + 1;
  if (nextCursor >= tourRun.stops.length) {
    await prisma.chatSession.update({
      where: { id: sessionId },
      data: { tourRun: null },
    });
    await insertSummaryMessage(
      sessionId,
      `Tour complete — ${tourRun.stops.length} stops done. Ask Compass anything about this leg, or pull up the Budget tab to see what's still un-priced.`,
    );
    return { ok: true, done: true };
  }

  const updated: TourRun = { ...tourRun, cursor: nextCursor };
  await prisma.chatSession.update({
    where: { id: sessionId },
    data: { tourRun: JSON.stringify(updated) },
  });
  const locId = tourRun.stops[nextCursor];
  const r = await insertTourMessage({
    sessionId,
    locationId: locId,
    cursor: nextCursor,
    totalStops: tourRun.stops.length,
  });
  if ("error" in r) return r;
  return { ok: true, cursor: nextCursor, locationId: locId, done: false };
}

export async function stopTour(sessionId: string): Promise<void> {
  await prisma.chatSession.update({
    where: { id: sessionId },
    data: { tourRun: null },
  });
}

// Detect "next/go/continue/keep going/advance/onwards" cues used to
// advance an active tour from chat input.
export const NEXT_CUE_RE = /^\s*(next|go|continue|keep going|advance|onwards?)\s*[!.?]*\s*$/i;
