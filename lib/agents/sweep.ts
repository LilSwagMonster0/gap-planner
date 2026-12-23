// Compass sweep — the bounded proactive pass. Runs the deterministic needs
// engine, the route-geometry zigzag check, and the Tavily-backed activity
// scout. ZERO Claude usage — this is code, not an agent turn, so it never
// touches the owner's Max subscription.
//
// Guards:
//   • Explicit runs come from POST /api/compass/sweep (UI affordance).
//   • Automatic runs are triggered opportunistically from the /api/insights
//     poll (fires on app load) but at most once per 24h, persisted in the
//     trip Memory namespace (needs_sweep:last_run). An in-process throttle
//     keeps the poll path from even reading the DB more than every 10 min.
//   • A module-level lock prevents concurrent sweeps.

import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { readMemory, writeMemory } from "./memory";
import { runNeedsSweep } from "./needs-engine";
import { auditTripRoutes } from "./route-geometry";
import { runActivitySweep, type ActivitySweepResult } from "./activity-scout";

const SWEEP_MEMORY_KEY = "needs_sweep:last_run";
const SWEEP_COOLDOWN_MS = 24 * 3600 * 1000;
const AUTO_CHECK_THROTTLE_MS = 10 * 60 * 1000;

let running = false;
let lastAutoCheck = 0;

export interface SweepResult {
  ranAt: string;
  tasksCreated: Array<{ id: string; title: string; locationName: string | null }>;
  tasksSkippedExisting: number;
  routeInsights: Array<{ id: string; title: string }>;
  activities: ActivitySweepResult;
}

export async function sweepStatus(): Promise<{ lastRunAt: string | null; due: boolean; running: boolean }> {
  const v = (await readMemory("trip", SWEEP_MEMORY_KEY)) as { at?: string } | null;
  const lastRunAt = v?.at && !isNaN(+new Date(v.at)) ? v.at : null;
  const due = !lastRunAt || Date.now() - new Date(lastRunAt).getTime() >= SWEEP_COOLDOWN_MS;
  return { lastRunAt, due, running };
}

// Zigzag audits → route insights, deduped by kind+title like push_insight.
async function pushRouteInsights(): Promise<Array<{ id: string; title: string }>> {
  const trip = await getActiveTrip();
  const audits = await auditTripRoutes();
  const pushed: Array<{ id: string; title: string }> = [];
  for (const a of audits.slice(0, 2)) {
    const title = `Zigzag route: ${a.scope}`.slice(0, 60);
    const path = a.suggestedOrder.map((p) => p.name).join(" → ");
    const body =
      `Current order covers ~${a.currentKm.toLocaleString()} km; reordering to ` +
      `${path} would cut ~${a.savingsKm.toLocaleString()} km (${Math.round(a.savingsPct * 100)}%). ` +
      `Ask Compass to walk through the trade-offs — nothing has been reordered.`;
    const actionUrl = a.scopeLocationId ? `/leg/${a.scopeLocationId}` : "/map";
    const existing = await prisma.insight.findFirst({
      where: { tripId: trip.id, dismissed: false, kind: "route", title },
    });
    if (existing) {
      const updated = await prisma.insight.update({
        where: { id: existing.id },
        data: { body, severity: "med", action: "Review order", actionUrl, locationId: a.scopeLocationId },
      });
      pushed.push({ id: updated.id, title });
    } else {
      const created = await prisma.insight.create({
        data: {
          tripId: trip.id,
          locationId: a.scopeLocationId,
          kind: "route",
          severity: "med",
          title,
          body,
          action: "Review order",
          actionUrl,
        },
      });
      pushed.push({ id: created.id, title });
    }
  }
  return pushed;
}

export async function runCompassSweep(opts: { force?: boolean } = {}): Promise<
  | { skipped: true; reason: string; lastRunAt: string | null }
  | ({ skipped: false } & SweepResult)
> {
  const status = await sweepStatus();
  if (running) return { skipped: true, reason: "a sweep is already running", lastRunAt: status.lastRunAt };
  if (!opts.force && !status.due) {
    return { skipped: true, reason: "swept within the last 24h", lastRunAt: status.lastRunAt };
  }

  running = true;
  try {
    const needs = await runNeedsSweep();
    const routeInsights = await pushRouteInsights();
    const activities = await runActivitySweep({ maxLocations: 3, force: false });
    const ranAt = new Date().toISOString();
    await writeMemory("trip", SWEEP_MEMORY_KEY, { at: ranAt });
    return {
      skipped: false,
      ranAt,
      tasksCreated: needs.created,
      tasksSkippedExisting: needs.skippedExisting,
      routeInsights,
      activities,
    };
  } finally {
    running = false;
  }
}

// Fire-and-forget hook for high-traffic read paths (the insights poll hits
// this on every app load). Cheap: an in-process timestamp throttles the DB
// check to once per 10 min; the 24h Memory guard bounds the actual work.
export function maybeAutoSweep(): void {
  const now = Date.now();
  if (now - lastAutoCheck < AUTO_CHECK_THROTTLE_MS) return;
  lastAutoCheck = now;
  void (async () => {
    try {
      const status = await sweepStatus();
      if (status.due && !status.running) await runCompassSweep();
    } catch {
      // best-effort — never let the sweep break a read path
    }
  })();
}
