// Needs engine — deterministic audit of every leg against a per-country
// needs checklist (visa/entry, vaccines, insurance, transit booking windows,
// lodging, gear, connectivity). Produces missing items as properly
// categorized/prioritized tasks with locationId, dueDate and cost estimates.
//
// Two consumers:
//   1. buildNeedsAuditBlock() — dry-run gap list injected into Compass's
//      auto-loaded plan doc every turn, so Compass "constantly thinks about"
//      what the owner needs without spending tool rounds.
//   2. runNeedsSweep() — actually creates the missing tasks. Called by
//      POST /api/compass/sweep (explicit button + ≤1×/24h auto on app load).
//
// Zero LLM cost: this is plain code over the local DB. DEDUPE RULE: never
// re-add a task whose normalized title already exists for that location —
// INCLUDING DONE ones (done = the owner handled it; don't resurrect it).

import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { autoTasksForCountry } from "@/lib/smart-tasks";
import type { TaskCategory, Priority } from "@/lib/types";

export interface NeedGap {
  locationId: string | null;   // null = trip-wide (e.g. insurance)
  locationName: string | null;
  category: TaskCategory;
  priority: Priority;
  title: string;
  notes: string | null;
  dueDate: string | null;      // YYYY-MM-DD
  costEstimateUsd: number | null;
  // Extra guard beyond exact-title dedupe: if any existing task title (same
  // scope) matches this pattern, the need is considered covered.
  coveredBy?: RegExp;
}

const DAY_MS = 86_400_000;

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dueFrom(anchor: Date | null, leadDays: number, now: Date): string | null {
  if (!anchor) return null;
  const due = new Date(anchor.getTime() - leadDays * DAY_MS);
  // Never emit a due date in the past — clamp to "2 days from now" so an
  // overdue-need still shows as actionable, not pre-failed.
  const floor = new Date(now.getTime() + 2 * DAY_MS);
  return isoDay(due < floor ? floor : due);
}

function normTitle(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");
}

interface PlanData {
  trip: Awaited<ReturnType<typeof getActiveTrip>>;
  legs: Array<{
    id: string; name: string; countryCode: string; arrivalDate: Date | null;
    departureDate: Date | null; predictedLodgingUsdPerNight: number | null;
    orderIndex: number;
  }>;
  subIdsByLeg: Map<string, string[]>;
  edges: Array<{ id: string; fromLocationId: string; toLocationId: string; modes: string; preferredMode: string | null; bookingStatus: string }>;
  // ALL tasks incl. DONE — dedupe must respect completed work.
  tasks: Array<{ id: string; title: string; status: string; locationId: string | null; category: string }>;
  stayPickLocationIds: Set<string>;
}

async function loadPlan(): Promise<PlanData> {
  const trip = await getActiveTrip();
  const [locations, edges, tasks, stayPicks] = await Promise.all([
    prisma.location.findMany({
      where: { tripId: trip.id, status: { not: "DROPPED" } },
      orderBy: [{ orderIndex: "asc" }],
    }),
    prisma.edge.findMany({ where: { tripId: trip.id } }),
    prisma.task.findMany({
      where: { tripId: trip.id },
      select: { id: true, title: true, status: true, locationId: true, category: true },
    }),
    prisma.pick.findMany({
      where: { tripId: trip.id, kind: "STAY", archived: false },
      select: { locationId: true },
    }),
  ]);
  const legs = locations.filter((l) => !l.parentId);
  const subIdsByLeg = new Map<string, string[]>();
  for (const l of locations) {
    if (!l.parentId) continue;
    const arr = subIdsByLeg.get(l.parentId) || [];
    arr.push(l.id);
    subIdsByLeg.set(l.parentId, arr);
  }
  return {
    trip,
    legs: legs.map((l) => ({
      id: l.id, name: l.name, countryCode: l.countryCode,
      arrivalDate: l.arrivalDate, departureDate: l.departureDate,
      predictedLodgingUsdPerNight: l.predictedLodgingUsdPerNight,
      orderIndex: l.orderIndex,
    })),
    subIdsByLeg,
    edges,
    tasks,
    stayPickLocationIds: new Set(stayPicks.map((p) => p.locationId).filter((x): x is string => !!x)),
  };
}

// Compute the full gap list. Pure read — no writes.
export async function auditNeeds(now = new Date()): Promise<NeedGap[]> {
  const plan = await loadPlan();
  const gaps: NeedGap[] = [];

  // Index existing tasks: exact normalized title per scope + all titles per
  // scope for pattern coverage. Tasks on a leg's SUB-cities count as covering
  // the leg (booking a Salvador hostel covers "first nights in Brazil").
  const titlesByScope = new Map<string, string[]>();
  const scopeKey = (locId: string | null) => locId ?? "trip";
  const legOfLocation = new Map<string, string>(); // any location id → leg id
  for (const leg of plan.legs) {
    legOfLocation.set(leg.id, leg.id);
    for (const subId of plan.subIdsByLeg.get(leg.id) || []) legOfLocation.set(subId, leg.id);
  }
  const pushTitle = (scope: string, title: string) => {
    const arr = titlesByScope.get(scope) || [];
    arr.push(normTitle(title));
    titlesByScope.set(scope, arr);
  };
  for (const t of plan.tasks) {
    pushTitle(scopeKey(t.locationId), t.title);
    pushTitle("trip", t.title); // trip-wide needs are covered by any task
    const legId = t.locationId ? legOfLocation.get(t.locationId) : null;
    if (legId && legId !== t.locationId) pushTitle(legId, t.title);
  }
  const covered = (locId: string | null, title: string, pattern?: RegExp): boolean => {
    const titles = titlesByScope.get(scopeKey(locId)) || [];
    const n = normTitle(title);
    if (titles.includes(n)) return true;
    if (pattern) return titles.some((t) => pattern.test(t));
    return false;
  };
  const addGap = (g: NeedGap) => {
    if (!covered(g.locationId, g.title, g.coveredBy)) gaps.push(g);
  };

  const tripStart = plan.trip.startDate;
  const daysUntil = (d: Date | null): number | null =>
    d ? Math.round((d.getTime() - now.getTime()) / DAY_MS) : null;

  // ── Trip-wide: travel insurance ──
  addGap({
    locationId: null,
    locationName: null,
    category: "MONEY",
    priority: "P1",
    title: `Travel insurance covering ${plan.trip.name}`,
    notes: "Get quotes for the full window (SafetyWing / World Nomads class). Price depends on months + coverage — don't guess, quote it.",
    dueDate: dueFrom(tripStart, 30, now),
    costEstimateUsd: null,
    coveredBy: /insurance/,
  });

  // ── Per leg ──
  for (const leg of plan.legs) {
    const arrival = leg.arrivalDate ?? tripStart;

    // 1. Country rules (visa / vaccine / gear / job) from smart-tasks.
    const rules = autoTasksForCountry(leg.countryCode);
    let hasEntryRule = false;
    for (const r of rules) {
      if (r.category === "VISA" || r.category === "DOC") hasEntryRule = true;
      addGap({
        locationId: leg.id,
        locationName: leg.name,
        category: r.category,
        priority: r.priority,
        title: r.title,
        notes: r.notes ?? null,
        dueDate: dueFrom(arrival, r.dueLeadDays ?? 45, now),
        costEstimateUsd: r.costEstimateUsd ?? null,
      });
    }

    // 2. Generic entry check when no country rule exists.
    if (!hasEntryRule) {
      addGap({
        locationId: leg.id,
        locationName: leg.name,
        category: "DOC",
        priority: "P1",
        title: `Confirm entry requirements — ${leg.name}`,
        notes: "Passport validity window, visa-free days, onward-ticket rule. Verify on the consulate / IATA Timatic site — never from memory.",
        dueDate: dueFrom(arrival, 45, now),
        costEstimateUsd: null,
        coveredBy: /(visa|entry|e-?visa|eta\b)/,
      });
    }

    // 3. Connectivity — eSIM / data per country.
    addGap({
      locationId: leg.id,
      locationName: leg.name,
      category: "MISC",
      priority: "P2",
      title: `eSIM / data plan — ${leg.name}`,
      notes: "Airalo/Holafly-class regional eSIM, or a local SIM on arrival. Check current pricing — don't budget blind.",
      dueDate: dueFrom(arrival, 5, now),
      costEstimateUsd: null,
      coveredBy: /(esim|e-sim|sim card|data plan)/,
    });

    // 4. Lodging — first nights, only when the leg is close enough to matter.
    const dToArrival = daysUntil(arrival);
    const hasLodgingCoverage =
      plan.stayPickLocationIds.has(leg.id) ||
      (plan.subIdsByLeg.get(leg.id) || []).some((id) => plan.stayPickLocationIds.has(id));
    if (dToArrival != null && dToArrival <= 60 && dToArrival > -30 && !hasLodgingCoverage) {
      addGap({
        locationId: leg.id,
        locationName: leg.name,
        category: "HOSTEL",
        priority: "P1",
        title: `Book first nights — ${leg.name}`,
        notes: "Lock the first 2–3 nights near the arrival point; wing the rest. Workaway/Worldpackers leads count as coverage too.",
        dueDate: dueFrom(arrival, 21, now),
        costEstimateUsd: leg.predictedLodgingUsdPerNight != null
          ? Math.round(leg.predictedLodgingUsdPerNight * 3)
          : null,
        coveredBy: /(hostel|lodging|first nights?|workaway|worldpackers|accommodation|airbnb|stay\b)/,
      });
    }
  }

  // ── Transit booking windows between consecutive legs ──
  const orderedLegs = [...plan.legs].sort((a, b) => a.orderIndex - b.orderIndex);
  for (let i = 1; i < orderedLegs.length; i++) {
    const prev = orderedLegs[i - 1];
    const cur = orderedLegs[i];
    const departure = prev.departureDate ?? cur.arrivalDate;
    const dToDeparture = daysUntil(departure);
    if (dToDeparture == null || dToDeparture > 60 || dToDeparture < -7) continue;

    const edge = plan.edges.find((e) => e.fromLocationId === prev.id && e.toLocationId === cur.id);
    // "any existing task mentioning both city names (in order)" covers the hop.
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pairPattern = new RegExp(
      `${esc(prev.name.toLowerCase().slice(0, 8))}.*${esc(cur.name.toLowerCase().slice(0, 8))}`,
    );

    if (!edge) {
      addGap({
        locationId: cur.id,
        locationName: cur.name,
        category: "MISC",
        priority: "P1",
        title: `Plan transit ${prev.name} → ${cur.name}`,
        notes: "No transit edge exists for this hop yet. Pick a mode + rough cost so the budget sees it.",
        dueDate: dueFrom(departure, 30, now),
        costEstimateUsd: null,
        coveredBy: pairPattern,
      });
      continue;
    }
    if (edge.bookingStatus === "BOOKED") continue;

    let modes: Array<{ mode?: string; costUsd?: number }> = [];
    try { modes = JSON.parse(edge.modes || "[]"); } catch { /* ignore */ }
    const preferred = edge.preferredMode
      ? modes.find((m) => m.mode === edge.preferredMode)
      : modes[0];
    if (preferred?.mode !== "flight") continue; // buses/ferries rarely need advance booking

    addGap({
      locationId: cur.id,
      locationName: cur.name,
      category: "FLIGHT",
      priority: dToDeparture <= 30 ? "P0" : "P1",
      title: `Book flight ${prev.name} → ${cur.name}`,
      notes: `Departure ~${departure ? isoDay(departure) : "TBD"} is ${dToDeparture}d out and the edge isn't BOOKED. Fares climb inside 3 weeks.`,
      dueDate: dueFrom(departure, 14, now),
      costEstimateUsd: typeof preferred.costUsd === "number" ? preferred.costUsd : null,
      coveredBy: pairPattern,
    });
  }

  return gaps;
}

// Create the missing tasks. Returns what was created vs already covered.
export async function runNeedsSweep(): Promise<{
  created: Array<{ id: string; title: string; locationName: string | null }>;
  skippedExisting: number;
}> {
  const trip = await getActiveTrip();
  const gaps = await auditNeeds();
  const created: Array<{ id: string; title: string; locationName: string | null }> = [];
  for (const g of gaps) {
    // Re-check exact title right before insert (belt over the audit's
    // suspenders — another writer may have landed between audit and now).
    const existing = await prisma.task.findMany({
      where: { tripId: trip.id, locationId: g.locationId },
      select: { title: true },
    });
    if (existing.some((t) => normTitle(t.title) === normTitle(g.title))) continue;
    const t = await prisma.task.create({
      data: {
        tripId: trip.id,
        locationId: g.locationId,
        category: g.category,
        title: g.title,
        notes: g.notes,
        priority: g.priority,
        status: "TODO",
        dueDate: g.dueDate ? new Date(g.dueDate) : null,
        costEstimateUsd: g.costEstimateUsd,
      },
    });
    created.push({ id: t.id, title: t.title, locationName: g.locationName });
  }
  return { created, skippedExisting: gaps.length - created.length };
}

// Compact dry-run gap list for Compass's auto-loaded plan doc. Empty string
// when the checklist is fully covered.
export async function buildNeedsAuditBlock(): Promise<string> {
  try {
    const gaps = await auditNeeds();
    if (gaps.length === 0) return "";
    const byLoc = new Map<string, string[]>();
    for (const g of gaps) {
      const key = g.locationName ?? "Trip-wide";
      const arr = byLoc.get(key) || [];
      arr.push(`${g.category} ${g.priority}: ${g.title}${g.dueDate ? ` (due ${g.dueDate})` : ""}`);
      byLoc.set(key, arr);
    }
    const lines: string[] = [];
    for (const [loc, items] of byLoc) {
      lines.push(`  ${loc}:`);
      for (const it of items) lines.push(`    - ${it}`);
    }
    return [
      "[NEEDS AUDIT — checklist gaps, no task exists for these yet]",
      ...lines,
      "  These are deterministic checklist gaps (visa/entry, vaccines, insurance, transit windows, lodging, gear, connectivity). Create the ones relevant to the current conversation or time-critical ones via add_task (it dedupes). The daily sweep files the rest.",
    ].join("\n");
  } catch {
    return "";
  }
}
