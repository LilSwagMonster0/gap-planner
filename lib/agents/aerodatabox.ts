// AeroDataBox flight-schedule lookup.
//
// Deterministic source for "what time does flight X on date Y leave/arrive?"
// so the model stops fabricating times from training-data memory.
//
// Data source: AeroDataBox via RapidAPI (BASIC plan ~1000 calls/mo, free).
// Endpoint: GET https://aerodatabox.p.rapidapi.com/flights/number/{FN}/{YYYY-MM-DD}
//
// Contract: queryFlightSchedule(...) NEVER throws. All errors return
// { found: false, source: "none" | "aerodatabox", note: "..." } so the
// model can speak honestly about what it couldn't look up.
//
// Key is read from process.env.RAPIDAPI_KEY (RapidAPI uses one key across
// all subscribed APIs on an account). Set it in apps/gap_planner/.env.
//
// AeroDataBox is paid. With Sol's hands.consumers flag on, each lookup asks Sol's
// Hands registry first (lib/sol-hands.ts); without a yes it returns found:false
// with the reason and spends nothing. Flag off: unchanged.

import { permitPaidTool } from "../sol-hands";

export interface ScheduleResult {
  flight_number: string;
  date: string;
  found: boolean;
  airline?: string;
  origin_iata?: string;
  destination_iata?: string;
  depart_time?: string;
  arrive_time?: string;
  duration_hrs?: number;
  aircraft?: string;
  source: "aerodatabox" | "none";
  note?: string;
}

const BASE_URL = "https://aerodatabox.p.rapidapi.com";
const HOST = "aerodatabox.p.rapidapi.com";
const TIMEOUT_MS = 10_000;

function normalizeFlightNumber(input: string): string {
  return String(input || "").replace(/[\s-]/g, "").toUpperCase();
}

function normalizeDate(input: string): { ok: true; date: string } | { ok: false; raw: string } {
  const raw = String(input || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const d = new Date(`${raw}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return { ok: true, date: raw };
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getUTCFullYear();
    const m = String(parsed.getUTCMonth() + 1).padStart(2, "0");
    const d = String(parsed.getUTCDate()).padStart(2, "0");
    return { ok: true, date: `${y}-${m}-${d}` };
  }
  return { ok: false, raw };
}

function normalizeIsoLocal(s: unknown): string | undefined {
  if (typeof s !== "string" || !s) return undefined;
  // AeroDataBox emits "YYYY-MM-DD HH:MM±HH:MM" or "YYYY-MM-DDTHH:MM±HH:MM".
  // Force T-separator and leave the offset alone.
  return s.replace(" ", "T");
}

function computeDurationHrs(
  departure: Record<string, unknown> | undefined,
  arrival: Record<string, unknown> | undefined,
): number | undefined {
  const tryPair = (a: unknown, b: unknown): number | undefined => {
    if (typeof a !== "string" || typeof b !== "string") return undefined;
    const ta = Date.parse(a.replace(" ", "T"));
    const tb = Date.parse(b.replace(" ", "T"));
    if (Number.isNaN(ta) || Number.isNaN(tb) || tb <= ta) return undefined;
    return Math.round(((tb - ta) / 3.6e6) * 10) / 10;
  };
  const depUtc = (departure?.scheduledTime as Record<string, unknown> | undefined)?.utc;
  const arrUtc = (arrival?.scheduledTime as Record<string, unknown> | undefined)?.utc;
  const utcDur = tryPair(depUtc, arrUtc);
  if (utcDur !== undefined) return utcDur;
  return tryPair(departure?.scheduledTimeLocal, arrival?.scheduledTimeLocal);
}

export async function queryFlightSchedule(q: {
  flight_number: string;
  date: string;
}): Promise<ScheduleResult> {
  const fn = normalizeFlightNumber(q.flight_number);
  const dateCheck = normalizeDate(q.date);
  if (!dateCheck.ok) {
    return {
      flight_number: fn,
      date: String(q.date || ""),
      found: false,
      source: "none",
      note: `Invalid date '${dateCheck.raw}' — expected YYYY-MM-DD`,
    };
  }
  const date = dateCheck.date;
  const echo = { flight_number: fn, date };

  const key = (process.env.RAPIDAPI_KEY || "").trim();
  if (!key) {
    return {
      ...echo,
      found: false,
      source: "none",
      note:
        "RAPIDAPI_KEY not configured — set it in apps/gap_planner/.env to enable schedule lookups",
    };
  }

  const permit = await permitPaidTool("flight_status", "aerodatabox", {
    purpose: `flight schedule ${fn} on ${date}`,
    requester: "apps/gap_planner/aerodatabox",
  });
  if (!permit.allowed) {
    return { ...echo, found: false, source: "none", note: `AeroDataBox not used: ${permit.note}` };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const url = `${BASE_URL}/flights/number/${encodeURIComponent(fn)}/${encodeURIComponent(date)}`;
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        "X-RapidAPI-Key": key,
        "X-RapidAPI-Host": HOST,
      },
      signal: controller.signal,
    });

    const fail = (note: string): ScheduleResult => ({
      ...echo, found: false, source: "aerodatabox", note,
    });
    if (resp.status === 401 || resp.status === 403) {
      return fail(
        "RAPIDAPI_KEY rejected by AeroDataBox — check key and verify subscription to AeroDataBox API on RapidAPI",
      );
    }
    if (resp.status === 429) {
      return fail("AeroDataBox rate-limited (free tier: ~1000/mo, ~10/min). Try again shortly.");
    }
    if (resp.status === 404) return fail(`No AeroDataBox record for ${fn} on ${date}`);
    if (!resp.ok) return fail(`AeroDataBox returned HTTP ${resp.status}`);

    const data = (await resp.json()) as unknown;
    const arr = Array.isArray(data) ? data : [];
    if (arr.length === 0) return fail(`No AeroDataBox record for ${fn} on ${date}`);

    const first = arr[0] as Record<string, unknown>;
    const departure = first.departure as Record<string, unknown> | undefined;
    const arrival = first.arrival as Record<string, unknown> | undefined;
    const airline = (first.airline as Record<string, unknown> | undefined)?.name;
    const aircraftObj = first.aircraft as Record<string, unknown> | undefined;
    const aircraft =
      (typeof aircraftObj?.model === "string" && aircraftObj.model) ||
      (typeof aircraftObj?.modelText === "string" && aircraftObj.modelText) ||
      undefined;
    const origin = (departure?.airport as Record<string, unknown> | undefined)?.iata;
    const destination = (arrival?.airport as Record<string, unknown> | undefined)?.iata;

    return {
      ...echo,
      found: true,
      source: "aerodatabox",
      airline: typeof airline === "string" ? airline : undefined,
      origin_iata: typeof origin === "string" ? origin : undefined,
      destination_iata: typeof destination === "string" ? destination : undefined,
      depart_time: normalizeIsoLocal(departure?.scheduledTimeLocal),
      arrive_time: normalizeIsoLocal(arrival?.scheduledTimeLocal),
      duration_hrs: computeDurationHrs(departure, arrival),
      aircraft: aircraft || undefined,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ...echo,
      found: false,
      source: "none",
      note: `AeroDataBox query failed: ${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
