// Derive a flat list of calendar events from the trip data.
// Events are the union of: stays (location ranges), transits (edges), and
// tasks (due dates). All views (month grid, timeline, ical) consume this.

import type { TransitOption } from "@/lib/types";

export interface RawLocation {
  id: string;
  name: string;
  parentId: string | null;
  status: string;
  countryCode: string;
  arrivalDate: string | null;
  departureDate: string | null;
  lat: number;
  lng: number;
  orderIndex: number;
  // Day-page consumers read these without a separate fetch. Optional so
  // older callers (calendar event derivation) can ignore them.
  visaNote?: string | null;
  weatherSummary?: string | null;
  foodCostNote?: string | null;
  riskBrief?: string | null;
  predictedLodgingUsdPerNight?: number | null;
  predictedDailyUsd?: number | null;
}
export interface RawEdge {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  modes: string;
  preferredMode: string | null;
  bookingStatus: string;
}
export interface RawTask {
  id: string;
  title: string;
  category: string;
  priority: string;
  status: string;
  dueDate: string | null;
  locationId: string | null;
  costEstimateUsd?: number | null;
}

export type CalEvent =
  | {
      kind: "stay";
      id: string;            // location id
      title: string;
      isCountry: boolean;
      status: string;
      countryCode: string;
      start: Date;
      end: Date;             // exclusive — last day = end - 1
      parentId: string | null;
      locationId: string;
    }
  | {
      kind: "transit";
      id: string;            // edge id
      mode: string;
      cost?: number;
      durationHrs?: number;
      from: string;          // location name
      to: string;            // location name
      fromId: string;
      toId: string;
      bookingStatus: string;
      date: Date;            // single day
    }
  | {
      kind: "task";
      id: string;
      title: string;
      category: string;
      priority: string;
      status: string;
      cost?: number;
      locationName: string | null;
      date: Date;
    };

function parseDate(s: string | null): Date | null {
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function dayKey(d: Date): string {
  return `${d.getUTCFullYear()}-${(d.getUTCMonth() + 1).toString().padStart(2, "0")}-${d.getUTCDate().toString().padStart(2, "0")}`;
}

export function deriveEvents(opts: {
  locations: RawLocation[];
  edges: RawEdge[];
  tasks: RawTask[];
}): CalEvent[] {
  const out: CalEvent[] = [];
  const locById = new Map(opts.locations.map((l) => [l.id, l]));

  // ── Stays ───────────────────────────────────────────────────────────
  for (const loc of opts.locations) {
    if (loc.status === "DROPPED") continue;
    const start = parseDate(loc.arrivalDate);
    const end = parseDate(loc.departureDate);
    if (!start || !end) continue;
    if (end.getTime() <= start.getTime()) continue;
    out.push({
      kind: "stay",
      id: loc.id,
      title: loc.name,
      isCountry: !loc.parentId,
      status: loc.status,
      countryCode: loc.countryCode,
      start,
      end,
      parentId: loc.parentId,
      locationId: loc.id,
    });
  }

  // ── Transits ────────────────────────────────────────────────────────
  // Place each transit on the arrival date of the destination (the day you
  // physically travel to land at B). If neither side has dates, skip it.
  for (const e of opts.edges) {
    const f = locById.get(e.fromLocationId);
    const t = locById.get(e.toLocationId);
    if (!f || !t) continue;
    const tStart = parseDate(t.arrivalDate);
    const fEnd = parseDate(f.departureDate);
    const date = tStart ?? fEnd;
    if (!date) continue;

    let mode = e.preferredMode || "bus";
    let cost: number | undefined;
    let durationHrs: number | undefined;
    try {
      const modes = JSON.parse(e.modes || "[]") as TransitOption[];
      const preferred = e.preferredMode
        ? modes.find((m) => m.mode === e.preferredMode)
        : modes[0];
      if (preferred) {
        mode = preferred.mode;
        cost = preferred.costUsd;
        durationHrs = preferred.durationHrs;
      }
    } catch {}

    out.push({
      kind: "transit",
      id: e.id,
      mode,
      cost,
      durationHrs,
      from: f.name,
      to: t.name,
      fromId: f.id,
      toId: t.id,
      bookingStatus: e.bookingStatus,
      date,
    });
  }

  // ── Tasks ───────────────────────────────────────────────────────────
  for (const tk of opts.tasks) {
    const date = parseDate(tk.dueDate);
    if (!date) continue;
    const loc = tk.locationId ? locById.get(tk.locationId) : null;
    out.push({
      kind: "task",
      id: tk.id,
      title: tk.title,
      category: tk.category,
      priority: tk.priority,
      status: tk.status,
      cost: tk.costEstimateUsd ?? undefined,
      locationName: loc?.name ?? null,
      date,
    });
  }

  return out;
}

// Detect "gap days" — days that fall WITHIN the trip's overall date window
// but have no country-level stay covering them. These are slots the owner
// hasn't planned yet ("free time" between legs). Days outside the trip
// window are NOT gap days — they're just "before the trip" / "after the
// trip" and shouldn't get warning treatment.
export function gapDays(events: CalEvent[], start: Date, end: Date): Set<string> {
  const stays = events.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay" && e.isCountry);
  const gaps = new Set<string>();
  if (stays.length === 0) return gaps;

  // Trip window = earliest country-stay start → latest country-stay end.
  // Anything outside that window is NOT a gap (it's outside the trip itself).
  const tripStart = new Date(Math.min(...stays.map((s) => s.start.getTime())));
  const tripEnd = new Date(Math.max(...stays.map((s) => s.end.getTime())));

  // Effective window = intersection of trip window and the requested range.
  const winStart = Math.max(start.getTime(), tripStart.getTime());
  const winEnd = Math.min(end.getTime(), tripEnd.getTime());
  if (winEnd <= winStart) return gaps;

  // Mark days covered by any country-level stay.
  const covered = new Set<string>();
  for (const s of stays) {
    const cur = new Date(Date.UTC(s.start.getUTCFullYear(), s.start.getUTCMonth(), s.start.getUTCDate()));
    while (cur.getTime() < s.end.getTime()) {
      covered.add(dayKey(cur));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }

  const cur = new Date(winStart);
  while (cur.getTime() < winEnd) {
    const k = dayKey(cur);
    if (!covered.has(k)) gaps.add(k);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return gaps;
}

// Detect overlap conflicts between top-level (country) stays.
export function stayConflicts(events: CalEvent[]): Array<{ a: string; b: string; from: Date; to: Date }> {
  const stays = events.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay" && e.isCountry);
  const out: Array<{ a: string; b: string; from: Date; to: Date }> = [];
  for (let i = 0; i < stays.length; i++) {
    for (let j = i + 1; j < stays.length; j++) {
      const a = stays[i], b = stays[j];
      const overlapStart = a.start.getTime() > b.start.getTime() ? a.start : b.start;
      const overlapEnd = a.end.getTime() < b.end.getTime() ? a.end : b.end;
      if (overlapEnd.getTime() > overlapStart.getTime()) {
        out.push({ a: a.title, b: b.title, from: overlapStart, to: overlapEnd });
      }
    }
  }
  return out;
}

// Bucket events by day for fast per-cell rendering in the month grid.
export function eventsByDay(events: CalEvent[]): Map<string, CalEvent[]> {
  const m = new Map<string, CalEvent[]>();
  const push = (k: string, e: CalEvent) => {
    const arr = m.get(k) ?? [];
    arr.push(e);
    m.set(k, arr);
  };
  for (const e of events) {
    if (e.kind === "stay") {
      const cur = new Date(Date.UTC(e.start.getUTCFullYear(), e.start.getUTCMonth(), e.start.getUTCDate()));
      while (cur.getTime() < e.end.getTime()) {
        push(dayKey(cur), e);
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
    } else {
      push(dayKey(e.date), e);
    }
  }
  return m;
}

// Helper for views: get the first (earliest start) and last (latest end) date
// across all events. Used for the timeline window.
export function eventsBounds(events: CalEvent[]): { start: Date; end: Date } | null {
  if (events.length === 0) return null;
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const e of events) {
    if (e.kind === "stay") {
      lo = Math.min(lo, e.start.getTime());
      hi = Math.max(hi, e.end.getTime());
    } else {
      const t = e.date.getTime();
      lo = Math.min(lo, t);
      hi = Math.max(hi, t + 86_400_000);
    }
  }
  return { start: new Date(lo), end: new Date(hi) };
}

export const dayKeyOf = dayKey;

// Days between two dates (UTC). End-exclusive.
export function daysBetween(a: Date, b: Date): number {
  const ms = b.getTime() - a.getTime();
  return Math.floor(ms / 86_400_000);
}

// First day of the month for a given date.
export function startOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}
export function endOfMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

// Parse a "YYYY-MM-DD" URL param into a UTC-midnight Date. Returns null on
// any malformed input. Critical: don't use `new Date(s)` which would adopt
// the user's local timezone and shift the day for users west of UTC.
export function parseDayParam(s: string): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const out = new Date(Date.UTC(y, mo - 1, d));
  // Validate roundtrip (catches Feb 30 etc.)
  if (out.getUTCFullYear() !== y || out.getUTCMonth() !== mo - 1 || out.getUTCDate() !== d) return null;
  return out;
}

// Filter events down to those touching `date` (UTC midnight). For stays:
// inclusive of start, exclusive of end. For point events: same calendar day.
export function eventsForDay(events: CalEvent[], date: Date): CalEvent[] {
  const k = dayKey(date);
  return events.filter((e) => {
    if (e.kind === "stay") {
      return e.start.getTime() <= date.getTime() && date.getTime() < e.end.getTime();
    }
    return dayKey(e.date) === k;
  });
}
