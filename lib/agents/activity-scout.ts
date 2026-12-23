// Activity scout — finds current fun activities for upcoming stays and saves
// the best as Picks (kind ACTIVITY) that the owner can promote to tasks on the
// Research tab.
//
// COST DISCIPLINE: the sweep path uses lib/research.ts (Tavily) directly —
// zero Claude usage. Compass's conversational path uses query_scout + the
// save_pick tool instead; both paths share the same guards:
//   • at most ~5 ACTIVE ACTIVITY picks per location (hard cap)
//   • at most one scout per location per 48h (Memory timestamp in the trip
//     namespace: activity_scout:<locationId> = { at: ISO })
// The Memory rows surface in Compass's [TRIP] memory dump automatically, so
// the model can see freshness without a tool call.

import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { researchOptions, type ResearchOption } from "@/lib/research";
import { readMemory, writeMemory } from "./memory";

export const ACTIVITY_PICK_CAP = 5;
export const ACTIVITY_SCOUT_COOLDOWN_MS = 48 * 3600 * 1000;

export function activityScoutMemoryKey(locationId: string): string {
  return `activity_scout:${locationId}`;
}

export async function lastScoutedAt(locationId: string): Promise<Date | null> {
  const v = (await readMemory("trip", activityScoutMemoryKey(locationId))) as { at?: string } | null;
  if (!v?.at) return null;
  const d = new Date(v.at);
  return isNaN(+d) ? null : d;
}

export async function markScouted(locationId: string): Promise<void> {
  await writeMemory("trip", activityScoutMemoryKey(locationId), { at: new Date().toISOString() });
}

export async function activePickCount(locationId: string): Promise<number> {
  const trip = await getActiveTrip();
  return prisma.pick.count({
    where: { tripId: trip.id, locationId, kind: "ACTIVITY", archived: false },
  });
}

// Rank research options: must have a URL; prefer photo + price + rating.
function rankOptions(options: ResearchOption[]): ResearchOption[] {
  return options
    .filter((o) => !!o.url)
    .map((o) => ({
      o,
      score:
        (o.photoUrl ? 2 : 0) +
        (o.priceUsd != null ? 2 : 0) +
        (o.rating != null ? 1 : 0) +
        (o.summary ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.o);
}

export interface ActivitySweepResult {
  scouted: Array<{ locationId: string; name: string; saved: number }>;
  skipped: Array<{ name: string; reason: string }>;
  note: string | null;
}

// Sweep the next few upcoming stays. Bounded: maxLocations (default 3),
// cooldown + cap enforced per location.
export async function runActivitySweep(opts: { maxLocations?: number; force?: boolean } = {}): Promise<ActivitySweepResult> {
  const maxLocations = Math.min(5, Math.max(1, opts.maxLocations ?? 3));
  const trip = await getActiveTrip();
  const now = new Date();

  if (!(process.env.TAVILY_API_KEY || "").trim()) {
    return { scouted: [], skipped: [], note: "No TAVILY_API_KEY — activity scouting disabled." };
  }

  const locations = await prisma.location.findMany({
    where: { tripId: trip.id, status: { not: "DROPPED" } },
    orderBy: [{ orderIndex: "asc" }],
  });

  // Upcoming stays: prefer dated sub-cities; legs without sub-cities stand in
  // for themselves. "Upcoming" = not already departed.
  const legs = locations.filter((l) => !l.parentId);
  const stays: typeof locations = [];
  for (const leg of legs) {
    const subs = locations.filter((l) => l.parentId === leg.id);
    const source = subs.length > 0 ? subs : [leg];
    for (const s of source) {
      const departed = s.departureDate && s.departureDate.getTime() < now.getTime();
      if (!departed) stays.push(s);
    }
  }
  stays.sort((a, b) => {
    const at = a.arrivalDate?.getTime() ?? Infinity;
    const bt = b.arrivalDate?.getTime() ?? Infinity;
    return at - bt;
  });

  const result: ActivitySweepResult = { scouted: [], skipped: [], note: null };
  let processed = 0;

  for (const stay of stays) {
    if (processed >= maxLocations) break;

    const existing = await activePickCount(stay.id);
    if (existing >= ACTIVITY_PICK_CAP) {
      result.skipped.push({ name: stay.name, reason: `cap (${existing}/${ACTIVITY_PICK_CAP} picks)` });
      continue;
    }
    if (!opts.force) {
      const last = await lastScoutedAt(stay.id);
      if (last && now.getTime() - last.getTime() < ACTIVITY_SCOUT_COOLDOWN_MS) {
        result.skipped.push({ name: stay.name, reason: "scouted <48h ago" });
        continue;
      }
    }

    processed++;
    const { options } = await researchOptions({
      kind: "ACTIVITY",
      locationName: stay.name,
      userQuery: "",
      maxResults: 8,
      dates: {
        start: stay.arrivalDate ? stay.arrivalDate.toISOString().slice(0, 10) : undefined,
        end: stay.departureDate ? stay.departureDate.toISOString().slice(0, 10) : undefined,
      },
    });

    // Mark scouted even on empty results so we don't hammer Tavily for a
    // location that has nothing indexed yet.
    await markScouted(stay.id);

    const room = ACTIVITY_PICK_CAP - existing;
    let saved = 0;
    for (const o of rankOptions(options)) {
      if (saved >= room) break;
      const dupe = await prisma.pick.findFirst({
        where: { tripId: trip.id, url: o.url, locationId: stay.id, archived: false },
        select: { id: true },
      });
      if (dupe) continue;
      await prisma.pick.create({
        data: {
          tripId: trip.id,
          locationId: stay.id,
          kind: "ACTIVITY",
          title: o.title.slice(0, 200),
          summary: o.summary ? o.summary.slice(0, 500) : null,
          url: o.url,
          photoUrl: o.photoUrl,
          priceUsd: o.priceUsd,
          source: o.source || null,
          // No auto-task: the owner promotes picks himself on the Research tab.
          taskId: null,
        },
      });
      saved++;
    }
    result.scouted.push({ locationId: stay.id, name: stay.name, saved });
  }

  return result;
}

// Compact per-leg activity-pick status for Compass's auto-doc.
export async function buildActivityPicksBlock(): Promise<string> {
  try {
    const trip = await getActiveTrip();
    const [locations, picks] = await Promise.all([
      prisma.location.findMany({
        where: { tripId: trip.id, status: { not: "DROPPED" } },
        select: { id: true, name: true, parentId: true },
        orderBy: [{ orderIndex: "asc" }],
      }),
      prisma.pick.findMany({
        where: { tripId: trip.id, kind: "ACTIVITY", archived: false },
        select: { locationId: true },
      }),
    ]);
    const countByLoc = new Map<string, number>();
    for (const p of picks) {
      if (!p.locationId) continue;
      countByLoc.set(p.locationId, (countByLoc.get(p.locationId) || 0) + 1);
    }
    const legs = locations.filter((l) => !l.parentId);
    const lines: string[] = [];
    for (const leg of legs) {
      const subIds = locations.filter((l) => l.parentId === leg.id).map((l) => l.id);
      const ids = [leg.id, ...subIds];
      const total = ids.reduce((acc, id) => acc + (countByLoc.get(id) || 0), 0);
      if (total > 0) {
        const perSub = locations
          .filter((l) => l.parentId === leg.id && (countByLoc.get(l.id) || 0) > 0)
          .map((l) => `${l.name} ${countByLoc.get(l.id)}`)
          .join(", ");
        lines.push(`  ${leg.name}: ${total} active${perSub ? ` (${perSub})` : ""}`);
      }
    }
    if (lines.length === 0) return "";
    return [
      `[ACTIVITY PICKS — Research tab, cap ${ACTIVITY_PICK_CAP}/location]`,
      ...lines,
      "  Scout-freshness timestamps live in [TRIP] memory as activity_scout:<locationId>. Don't re-scout a location fresher than 48h.",
    ].join("\n");
  } catch {
    return "";
  }
}
