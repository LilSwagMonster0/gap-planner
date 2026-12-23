import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function safeJSON<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/** Read an edge's `modes` JSON tolerantly.
 *
 *  Two generations of writers exist: early Compass turns wrote the tool's
 *  snake_case keys straight through (`duration_hrs` / `cost_usd`), later ones
 *  write camelCase. Reading only camelCase made those old edges render with a
 *  blank duration and no price — the data was there the whole time. Normalize
 *  on the way in so every consumer (panel, storyboard, budget) sees one shape.
 */
export function parseModes(raw: string | null | undefined): import("./types").TransitOption[] {
  const arr = safeJSON<any[]>(raw, []);
  if (!Array.isArray(arr)) return [];
  return arr.filter(Boolean).map((m: any) => ({
    mode: m.mode,
    durationHrs: m.durationHrs ?? m.duration_hrs ?? undefined,
    costUsd: m.costUsd ?? m.cost_usd ?? undefined,
    providerLink: m.providerLink ?? m.provider_link ?? undefined,
    notes: m.notes ?? undefined,
    confirmation: m.confirmation ?? m.booking_ref ?? m.bookingRef ?? undefined,
    ticketNumber: m.ticketNumber ?? m.ticket_number ?? undefined,
    bookedVia: m.bookedVia ?? m.booked_via ?? undefined,
    segments: Array.isArray(m.segments)
      ? m.segments.filter(Boolean).map((s: any) => ({
          carrier: s.carrier ?? undefined,
          flightNumber: s.flightNumber ?? s.flight_number ?? undefined,
          fromCode: s.fromCode ?? s.from_code ?? undefined,
          fromName: s.fromName ?? s.from_name ?? undefined,
          toCode: s.toCode ?? s.to_code ?? undefined,
          toName: s.toName ?? s.to_name ?? undefined,
          departTime: s.departTime ?? s.depart_time ?? undefined,
          arriveTime: s.arriveTime ?? s.arrive_time ?? undefined,
          durationHrs: s.durationHrs ?? s.duration_hrs ?? undefined,
          notes: s.notes ?? undefined,
        }))
      : undefined,
  }));
}

export function formatDateRange(start?: Date | string | null, end?: Date | string | null): string {
  if (!start && !end) return "—";
  // Dates land as UTC midnight (`new Date("2026-08-18")`). Formatting in the
  // browser's zone renders Aug 17 anywhere west of Greenwich — pin to UTC.
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const s = start ? fmt(new Date(start)) : "?";
  const e = end ? fmt(new Date(end)) : "?";
  return s === e ? s : `${s} → ${e}`;
}

export function daysBetween(a: Date | string, b: Date | string): number {
  const ms = new Date(b).getTime() - new Date(a).getTime();
  return Math.round(ms / 86_400_000);
}

/** A "stretch" pseudo-stop is a span of route (e.g. "Salvador → Rio coast"),
    not a city — maps render it as a dashed capsule instead of a point pin. */
export function isStretchStop(name: string): boolean {
  return name.includes("→") || name.includes("↔") || /\bcoast\b|\bloop\b|\broad ?trip\b/i.test(name);
}

export function formatUsd(n?: number | null): string {
  if (n == null) return "—";
  return `$${n.toFixed(0)}`;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function debounce<T extends (...a: unknown[]) => void>(fn: T, ms = 150) {
  let t: ReturnType<typeof setTimeout> | null = null;
  return (...args: Parameters<T>) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
