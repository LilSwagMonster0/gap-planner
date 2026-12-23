// Budget computation — three modes:
//
//   known        : only what's locked in (BOOKED edges, paid task costs,
//                  actual lodging/daily logged per leg).
//   predict      : Known + estimated transit (all edges via preferred mode
//                  cost) + estimated task fees (visas, vaccines, gear).
//                  i.e. the predictable hard costs of getting through the
//                  trip — no daily lifestyle.
//   full_predict : Predict + per-leg lifestyle (predicted lodging/night
//                  × nights + predicted daily × days).
//
// Each mode returns a Total + a Category breakdown + a Per-Leg breakdown.

import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import type { TransitOption } from "@/lib/types";

export type BudgetMode = "known" | "predict" | "full_predict";

export interface BudgetCategory {
  key: "transport" | "lodging" | "daily" | "fees";
  label: string;
  amountUsd: number;
  // For each line, surface a small note like "12 of 15 edges have a cost".
  coverage?: { covered: number; total: number };
}

export interface BudgetLeg {
  id: string;
  name: string;
  countryCode: string;
  arrivalDate: string | null;
  departureDate: string | null;
  nights: number; // computed; 0 if dates missing
  transportUsd: number; // edges TOUCHING this leg, half-allocated each side
  lodgingUsd: number;
  dailyUsd: number;
  feesUsd: number;
  totalUsd: number;
  // Whether each component is complete enough to be trustworthy.
  warnings: string[];
}

export interface BudgetResult {
  mode: BudgetMode;
  budgetUsd: number | null; // trip target
  totalUsd: number;
  remainingUsd: number | null; // budget - total, null if no target
  categories: BudgetCategory[];
  legs: BudgetLeg[];
  // Diagnostic — counts that drove the math.
  diagnostics: {
    edgesTotal: number;
    edgesWithCost: number;
    legsTotal: number;
    legsWithDates: number;
    legsWithLodgingPredict: number;
    legsWithDailyPredict: number;
    tasksWithEstimate: number;
    tasksWithActual: number;
  };
}

function modeCost(modes: TransitOption[], preferredMode: string | null): number | null {
  if (!modes.length) return null;
  const preferred = preferredMode
    ? modes.find((m) => m.mode === preferredMode)
    : null;
  const candidates = preferred ? [preferred] : modes;
  const withCost = candidates.find((m) => typeof m.costUsd === "number");
  if (withCost?.costUsd != null) return withCost.costUsd;
  // Last fallback: any cost on any mode.
  const any = modes.find((m) => typeof m.costUsd === "number");
  return any?.costUsd ?? null;
}

function nightsBetween(a: Date | null, b: Date | null): number {
  if (!a || !b) return 0;
  const ms = b.getTime() - a.getTime();
  if (ms <= 0) return 0;
  return Math.max(0, Math.round(ms / 86_400_000));
}

export async function computeBudget(
  mode: BudgetMode,
  opts: { legIds?: string[] } = {},
): Promise<BudgetResult> {
  const trip = await getActiveTrip();

  const [allLocations, allEdges, allTasks] = await Promise.all([
    prisma.location.findMany({
      where: { tripId: trip.id, status: { not: "DROPPED" } },
      orderBy: [{ parentId: "asc" }, { orderIndex: "asc" }],
    }),
    prisma.edge.findMany({ where: { tripId: trip.id } }),
    prisma.task.findMany({ where: { tripId: trip.id } }),
  ]);

  const allTopLegs = allLocations.filter((l) => !l.parentId);

  // Scope to selected legs if requested. A location is "in scope" if it's
  // one of the selected top-legs or a child of one. Edges count if at least
  // one endpoint is in scope (so entry/exit transit is captured). Tasks
  // count if they're pinned to a scoped location (untagged tasks are
  // trip-wide and excluded from a per-leg view).
  const legIds = opts.legIds && opts.legIds.length > 0 ? opts.legIds : null;
  const legIdSet = legIds ? new Set(legIds) : null;
  const inScopeLocId = (id: string): boolean => {
    if (!legIdSet) return true;
    if (legIdSet.has(id)) return true;
    const loc = allLocations.find((l) => l.id === id);
    return !!(loc?.parentId && legIdSet.has(loc.parentId));
  };

  const locations = legIdSet
    ? allLocations.filter((l) => inScopeLocId(l.id))
    : allLocations;
  const edges = legIdSet
    ? allEdges.filter((e) => inScopeLocId(e.fromLocationId) || inScopeLocId(e.toLocationId))
    : allEdges;
  const tasks = legIdSet
    ? allTasks.filter((t) => t.locationId && inScopeLocId(t.locationId))
    : allTasks;

  const topLegs = locations.filter((l) => !l.parentId);
  const childrenByParent = new Map<string, typeof locations>();
  for (const l of locations) {
    if (l.parentId) {
      const arr = childrenByParent.get(l.parentId) || [];
      arr.push(l);
      childrenByParent.set(l.parentId, arr);
    }
  }
  const locationById = new Map(locations.map((l) => [l.id, l]));

  // Per-leg accumulator.
  const legAcc: Record<string, BudgetLeg> = {};
  for (const l of topLegs) {
    legAcc[l.id] = {
      id: l.id,
      name: l.name,
      countryCode: l.countryCode,
      arrivalDate: l.arrivalDate?.toISOString() ?? null,
      departureDate: l.departureDate?.toISOString() ?? null,
      nights: nightsBetween(l.arrivalDate, l.departureDate),
      transportUsd: 0,
      lodgingUsd: 0,
      dailyUsd: 0,
      feesUsd: 0,
      totalUsd: 0,
      warnings: [],
    };
  }

  // Roll a sub-location's spend up to its parent leg.
  const legOfLocation = (id: string): string | null => {
    const loc = locationById.get(id);
    if (!loc) return null;
    return loc.parentId ?? loc.id;
  };

  // ─── Transport ─────────────────────────────────────────────────────────
  let transportTotal = 0;
  let edgesWithCost = 0;
  for (const e of edges) {
    const modes: TransitOption[] = (() => {
      try { return JSON.parse(e.modes || "[]"); } catch { return []; }
    })();
    const isBooked = e.bookingStatus === "BOOKED";
    const estimated = modeCost(modes, e.preferredMode);
    let amount: number | null = null;

    if (mode === "known") {
      // Only count if booked + we have a price
      if (isBooked) amount = e.bookedCostUsd ?? estimated ?? null;
    } else {
      // predict + full_predict: use bookedCost if set, else estimated.
      amount = e.bookedCostUsd ?? estimated;
    }

    if (amount != null && amount >= 0) {
      edgesWithCost++;
      transportTotal += amount;
      // Half to each leg if both endpoints belong to legs (or are legs).
      const fromLeg = legOfLocation(e.fromLocationId);
      const toLeg = legOfLocation(e.toLocationId);
      const half = amount / 2;
      if (fromLeg && legAcc[fromLeg]) legAcc[fromLeg].transportUsd += half;
      if (toLeg && legAcc[toLeg]) legAcc[toLeg].transportUsd += half;
    }
  }

  // ─── Fees (tasks) ──────────────────────────────────────────────────────
  let feesTotal = 0;
  let tasksWithEstimate = 0;
  let tasksWithActual = 0;
  for (const t of tasks) {
    const hasEst = typeof t.costEstimateUsd === "number";
    const hasAct = typeof t.actualCostUsd === "number";
    if (hasEst) tasksWithEstimate++;
    if (hasAct) tasksWithActual++;

    let amount: number | null = null;
    if (mode === "known") {
      if (hasAct) amount = t.actualCostUsd!;
    } else {
      amount = (hasAct ? t.actualCostUsd : hasEst ? t.costEstimateUsd : null) ?? null;
    }
    if (amount != null && amount >= 0) {
      feesTotal += amount;
      if (t.locationId) {
        const lid = legOfLocation(t.locationId);
        if (lid && legAcc[lid]) legAcc[lid].feesUsd += amount;
      }
    }
  }

  // ─── Lodging + Daily (per-leg) ─────────────────────────────────────────
  let lodgingTotal = 0;
  let dailyTotal = 0;
  let legsWithDates = 0;
  let legsWithLodgingPredict = 0;
  let legsWithDailyPredict = 0;

  for (const leg of topLegs) {
    const acc = legAcc[leg.id];
    const nights = acc.nights;
    if (acc.arrivalDate && acc.departureDate) legsWithDates++;

    // Prefer summing children if any have predictions; else fall back to leg.
    const kids = childrenByParent.get(leg.id) || [];

    // Helper: sum of (predicted-or-actual × nights) across this leg.
    const accumulateLodging = (fields: { pred: "predictedLodgingUsdPerNight"; act: "actualLodgingUsd" }): { amount: number; predictKnown: boolean } => {
      // KNOWN mode: only sum actuals.
      if (mode === "known") {
        let sum = 0;
        let any = false;
        if (typeof leg.actualLodgingUsd === "number") { sum += leg.actualLodgingUsd; any = true; }
        for (const k of kids) {
          if (typeof k.actualLodgingUsd === "number") { sum += k.actualLodgingUsd; any = true; }
        }
        return { amount: sum, predictKnown: any };
      }
      // PREDICT: don't include lodging at all.
      if (mode === "predict") return { amount: 0, predictKnown: true };
      // FULL_PREDICT: sum actuals where present, else predicted/night × nights.
      let sum = 0;
      let any = false;
      // Children with day-specific dates take precedence.
      let kidsCovered = 0;
      let kidNightsSum = 0;
      for (const k of kids) {
        const kn = nightsBetween(k.arrivalDate, k.departureDate);
        if (typeof k.actualLodgingUsd === "number") { sum += k.actualLodgingUsd; any = true; }
        else if (typeof k.predictedLodgingUsdPerNight === "number" && kn > 0) {
          sum += k.predictedLodgingUsdPerNight * kn;
          any = true;
          kidsCovered++;
          kidNightsSum += kn;
        }
      }
      // For the residual nights at the leg level, use the leg's own prediction.
      const residualNights = Math.max(0, nights - kidNightsSum);
      if (typeof leg.actualLodgingUsd === "number" && kidsCovered === 0) {
        sum += leg.actualLodgingUsd; any = true;
      } else if (typeof leg.predictedLodgingUsdPerNight === "number" && residualNights > 0) {
        sum += leg.predictedLodgingUsdPerNight * residualNights; any = true;
      }
      return { amount: sum, predictKnown: any };
    };

    const accumulateDaily = (): { amount: number; predictKnown: boolean } => {
      if (mode === "known") {
        let sum = 0; let any = false;
        if (typeof leg.actualDailyUsd === "number") { sum += leg.actualDailyUsd; any = true; }
        for (const k of kids) if (typeof k.actualDailyUsd === "number") { sum += k.actualDailyUsd; any = true; }
        return { amount: sum, predictKnown: any };
      }
      if (mode === "predict") return { amount: 0, predictKnown: true };
      // FULL_PREDICT.
      let sum = 0; let any = false;
      let kidNightsSum = 0;
      for (const k of kids) {
        const kn = nightsBetween(k.arrivalDate, k.departureDate);
        if (typeof k.actualDailyUsd === "number") { sum += k.actualDailyUsd; any = true; }
        else if (typeof k.predictedDailyUsd === "number" && kn > 0) {
          sum += k.predictedDailyUsd * kn; any = true; kidNightsSum += kn;
        }
      }
      const residualNights = Math.max(0, nights - kidNightsSum);
      if (typeof leg.actualDailyUsd === "number" && kidNightsSum === 0) {
        sum += leg.actualDailyUsd; any = true;
      } else if (typeof leg.predictedDailyUsd === "number" && residualNights > 0) {
        sum += leg.predictedDailyUsd * residualNights; any = true;
      }
      return { amount: sum, predictKnown: any };
    };

    const lodging = accumulateLodging({ pred: "predictedLodgingUsdPerNight", act: "actualLodgingUsd" });
    const daily = accumulateDaily();

    acc.lodgingUsd = lodging.amount;
    acc.dailyUsd = daily.amount;
    lodgingTotal += lodging.amount;
    dailyTotal += daily.amount;

    if (typeof leg.predictedLodgingUsdPerNight === "number") legsWithLodgingPredict++;
    if (typeof leg.predictedDailyUsd === "number") legsWithDailyPredict++;

    if (mode === "full_predict") {
      if (nights === 0) acc.warnings.push("missing arrival/departure dates");
      if (lodging.amount === 0 && nights > 0) acc.warnings.push("no lodging estimate");
      if (daily.amount === 0 && nights > 0) acc.warnings.push("no daily-spend estimate");
    }

    acc.totalUsd = acc.transportUsd + acc.lodgingUsd + acc.dailyUsd + acc.feesUsd;
  }

  const totalUsd = transportTotal + lodgingTotal + dailyTotal + feesTotal;

  const categories: BudgetCategory[] = [
    {
      key: "transport",
      label: "Transport",
      amountUsd: transportTotal,
      coverage: { covered: edgesWithCost, total: edges.length },
    },
    ...(mode !== "predict"
      ? [
          { key: "lodging" as const, label: "Lodging", amountUsd: lodgingTotal, coverage: { covered: legsWithLodgingPredict, total: topLegs.length } },
          { key: "daily" as const, label: "Daily (food + activities)", amountUsd: dailyTotal, coverage: { covered: legsWithDailyPredict, total: topLegs.length } },
        ]
      : []),
    {
      key: "fees",
      label: "Fees (visas / vaccines / gear)",
      amountUsd: feesTotal,
      coverage: { covered: mode === "known" ? tasksWithActual : tasksWithEstimate + tasksWithActual, total: tasks.length },
    },
  ];

  return {
    mode,
    budgetUsd: trip.budgetUsd,
    totalUsd,
    remainingUsd: trip.budgetUsd != null ? trip.budgetUsd - totalUsd : null,
    categories,
    legs: topLegs.map((l) => legAcc[l.id]),
    diagnostics: {
      edgesTotal: edges.length,
      edgesWithCost,
      legsTotal: topLegs.length,
      legsWithDates,
      legsWithLodgingPredict,
      legsWithDailyPredict,
      tasksWithEstimate,
      tasksWithActual,
    },
  };
}
