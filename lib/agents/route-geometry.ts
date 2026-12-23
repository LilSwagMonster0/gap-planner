// Route geometry — cheap zigzag detection for Compass's sequencing discipline.
//
// Compares the great-circle length of the CURRENT itinerary order against a
// nearest-neighbor + 2-opt improved order (first stop anchored — the entry
// city is usually fixed by an inbound flight). When the current order is
// meaningfully longer, the audit is surfaced in Compass's auto-loaded plan
// doc so it can PROPOSE a better order in chat + push_insight. Geometry is
// straight-line only: it deliberately knows nothing about booked transit,
// dates, or entry/exit constraints — Compass layers that reasoning on top,
// and it must NEVER silently reorder.

import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

export interface RoutePoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
}

export interface RouteAudit {
  scope: string;              // "top-level legs" or "<Leg> sub-stops"
  scopeLocationId: string | null; // leg id for sub-stop audits, null for legs
  currentKm: number;
  bestKm: number;
  savingsKm: number;
  savingsPct: number;         // 0..1
  currentOrder: RoutePoint[];
  suggestedOrder: RoutePoint[];
  zigzag: boolean;            // true when savings clear the noise thresholds
}

const EARTH_R_KM = 6371;

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function totalRouteKm(pts: Array<{ lat: number; lng: number }>): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += haversineKm(pts[i - 1], pts[i]);
  return sum;
}

// Nearest-neighbor path starting at index 0 (entry point stays fixed).
function nearestNeighborOrder(pts: RoutePoint[]): number[] {
  const n = pts.length;
  const visited = new Array(n).fill(false);
  const order = [0];
  visited[0] = true;
  for (let step = 1; step < n; step++) {
    const last = pts[order[order.length - 1]];
    let bestIdx = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (visited[i]) continue;
      const d = haversineKm(last, pts[i]);
      if (d < bestD) { bestD = d; bestIdx = i; }
    }
    order.push(bestIdx);
    visited[bestIdx] = true;
  }
  return order;
}

// 2-opt improvement pass, first stop pinned. O(n²) per sweep — trivial for
// itineraries (n ≤ ~20).
function twoOpt(pts: RoutePoint[], order: number[]): number[] {
  const dist = (i: number, j: number) => haversineKm(pts[order[i]], pts[order[j]]);
  let improved = true;
  let guard = 0;
  while (improved && guard++ < 40) {
    improved = false;
    for (let i = 1; i < order.length - 1; i++) {
      for (let k = i + 1; k < order.length; k++) {
        // Reversing order[i..k]: edge (i-1,i)+(k,k+1) → (i-1,k)+(i,k+1)
        const before = dist(i - 1, i) + (k + 1 < order.length ? dist(k, k + 1) : 0);
        const after = dist(i - 1, k) + (k + 1 < order.length ? dist(i, k + 1) : 0);
        if (after + 1e-9 < before) {
          const seg = order.slice(i, k + 1).reverse();
          order.splice(i, seg.length, ...seg);
          improved = true;
        }
      }
    }
  }
  return order;
}

// Thresholds that separate "real zigzag" from noise, on 4+ stops: always at
// least 100 km saved, AND either a big relative win (≥15%) or a big absolute
// win (≥250 km — a real travel day even when the route is long enough that
// the percentage looks small).
const MIN_STOPS = 4;
const MIN_SAVINGS_PCT = 0.15;
const MIN_SAVINGS_KM = 100;
const MIN_SAVINGS_KM_ABS = 250;

export function analyzeRouteOrder(
  pts: RoutePoint[],
  scope: string,
  scopeLocationId: string | null = null,
  opts: { requirePct?: boolean } = {},
): RouteAudit | null {
  if (pts.length < MIN_STOPS) return null;
  const currentKm = totalRouteKm(pts);
  if (currentKm <= 0) return null;
  const order = twoOpt(pts, nearestNeighborOrder(pts));
  const suggested = order.map((i) => pts[i]);
  const bestKm = totalRouteKm(suggested);
  const savingsKm = currentKm - bestKm;
  const savingsPct = savingsKm / currentKm;
  // Top-level (intercontinental, flight-based) audits demand the relative
  // win — a few thousand km is noise against a season-anchored world route.
  // Sub-stop (overland) audits also accept the absolute trigger: 250 km of
  // backtracking inside one country is a lost bus day regardless of percent.
  const zigzag =
    savingsKm >= MIN_SAVINGS_KM &&
    (savingsPct >= MIN_SAVINGS_PCT ||
      (!opts.requirePct && savingsKm >= MIN_SAVINGS_KM_ABS));
  return {
    scope,
    scopeLocationId,
    currentKm: Math.round(currentKm),
    bestKm: Math.round(bestKm),
    savingsKm: Math.round(savingsKm),
    savingsPct,
    currentOrder: pts,
    suggestedOrder: suggested,
    zigzag,
  };
}

// Audit the active trip: top-level leg order + each leg's sub-stop order.
// Returns only the audits that cleared the zigzag thresholds.
export async function auditTripRoutes(): Promise<RouteAudit[]> {
  const trip = await getActiveTrip();
  const locations = await prisma.location.findMany({
    where: { tripId: trip.id, status: { not: "DROPPED" } },
    orderBy: [{ orderIndex: "asc" }],
  });
  const toPoint = (l: (typeof locations)[number]): RoutePoint => ({
    id: l.id, name: l.name, lat: l.lat, lng: l.lng,
  });

  const audits: RouteAudit[] = [];
  const legs = locations.filter((l) => !l.parentId);

  const legAudit = analyzeRouteOrder(legs.map(toPoint), "top-level legs", null, { requirePct: true });
  if (legAudit?.zigzag) audits.push(legAudit);

  for (const leg of legs) {
    const subs = locations.filter((l) => l.parentId === leg.id);
    const subAudit = analyzeRouteOrder(subs.map(toPoint), `${leg.name} sub-stops`, leg.id);
    if (subAudit?.zigzag) audits.push(subAudit);
  }
  return audits;
}

const fmtKm = (km: number) => `${km.toLocaleString()} km`;

// Compact text block for Compass's auto-loaded plan doc. Empty string when
// every route already reads clean.
export async function buildRouteAuditBlock(): Promise<string> {
  try {
    const audits = await auditTripRoutes();
    if (audits.length === 0) return "";
    const lines = audits.map((a) => {
      const path = a.suggestedOrder.map((p) => p.name).join(" → ");
      return (
        `  ${a.scope}: current order ≈${fmtKm(a.currentKm)}; a cleaner order ≈${fmtKm(a.bestKm)} ` +
        `(saves ~${fmtKm(a.savingsKm)}, ${Math.round(a.savingsPct * 100)}%). ` +
        `Suggested: ${path}`
      );
    });
    return [
      "[ROUTE GEOMETRY — zigzag check, straight-line distances only]",
      ...lines,
      "  Note: geometry ignores dates, booked transit, and entry/exit airports. Propose reorders in chat with reasoning (+ one push_insight kind 'route'); NEVER call reorder_locations without the owner's explicit yes.",
    ].join("\n");
  } catch {
    return "";
  }
}
