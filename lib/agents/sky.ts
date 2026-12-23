// Sky — flight pricing + fare-research agent.
//
// Hits real data sources in parallel and merges results. Sky's contract: it
// returns a REAL bookable/observed fare, a REAL typical-price range, or an
// honest gap — never a fabricated number. Two failure modes from older builds
// drove this design: (a) leaking Duffel test-sandbox simulated prices into the
// cheapest-picker, and (b) web-snippet / haversine "estimates" that looked
// like fares but weren't date-locked. Both are gone.
//
// SOURCES:
//   1. Duffel (NDC) — REAL, bookable, live fares across 300+ airlines.
//      ONLY used as a price feed when the token is `duffel_live_…`. A test
//      token (`duffel_test_…`) is sandbox/simulated, so it's used for IATA
//      resolution ONLY and skipped as a fare source. source="duffel".
//   2. SerpAPI Google Flights (deep_search=true → browser parity) — real
//      Google Flights results + Google's own `price_insights` typical-range
//      band. source="serpapi".
//   3. Kiwi Tequila — opportunistic second source (invite-only now; used only
//      if a key is present). source="kiwi".
//   4. Google Flights deep-link — the live click. price_usd=0, NOT a fare.
//      source="google".
//
// RESEARCH vs SEARCH: when live offers exist Sky returns them (mode "search")
// and attaches Google's typical-range band as context. When no offer is in
// range but Google publishes a typical range, Sky returns that (mode
// "research") clearly labelled "typical, not a live fare". When there's
// nothing (common for far-future dates Google hasn't loaded), Sky says so
// (mode "gap") and points Compass at Scout for typical seasonal ranges.

import { permitPaidTool } from "../sol-hands";

// Sol's Hands rail (flag hands.consumers; off: unchanged). Each paid search below asks Sol core first,
// for exactly this route, date and filters; without the owner's yes it is not called and spends nothing.
// The latest refusal per source and route is kept so runSkyStream can say why a source was skipped.
const SKY_REQUESTER = "apps/gap_planner/sky";
const handsRefusals = new Map<string, string>();

function refusalKey(tool: string, origin: string, dest: string, date: string): string {
  return `${tool}|${origin}|${dest}|${date}`;
}

function filtersNote(opts: FlightSearchOpts): string {
  const parts = [
    opts.stops ? `stops ${opts.stops}` : "",
    opts.cabin_class ? `cabin ${opts.cabin_class}` : "",
    opts.include_airlines?.length ? `only ${opts.include_airlines.join(",")}` : "",
    opts.exclude_airlines?.length ? `not ${opts.exclude_airlines.join(",")}` : "",
  ].filter(Boolean);
  return parts.length ? ` (${parts.join("; ")})` : "";
}

async function mayUse(capability: string, tool: string, label: string, origin: string, dest: string,
                      date: string, opts: FlightSearchOpts): Promise<boolean> {
  const permit = await permitPaidTool(capability, tool, {
    purpose: `Sky: ${label} ${origin}→${dest} on ${date}${filtersNote(opts)}`,
    requester: SKY_REQUESTER,
  });
  const key = refusalKey(tool, origin, dest, date);
  if (permit.allowed) {
    handsRefusals.delete(key);
    return true;
  }
  handsRefusals.set(key, permit.note);
  return false;
}

/** Why Sol's Hands rail kept a paid source from this search, if it did. */
export function skyHandsRefusal(tool: string, origin: string, dest: string, date: string): string | undefined {
  return handsRefusals.get(refusalKey(tool, origin, dest, date));
}

export interface SkyInput {
  origin: string;
  destination: string;
  dateRange: string;
  flexibilityDays?: number;
  originLat?: number;
  originLng?: number;
  destLat?: number;
  destLng?: number;
  // Filters (surface SerpAPI / Kiwi / Duffel knobs).
  stops?: 0 | 1 | 2; // 0=any (default), 1=nonstop only, 2=≤1 stop
  include_airlines?: string[]; // IATA codes, e.g. ["IB"]
  exclude_airlines?: string[]; // mutually exclusive with include_airlines
  cabin_class?: "economy" | "premium_economy" | "business" | "first";
}

export interface FlightOption {
  price_usd: number;
  airline?: string;
  operating_carrier?: string;
  flight_number?: string;
  depart_time?: string; // ISO 8601 local e.g. "2026-06-05T19:25"
  arrive_time?: string;
  cabin_class?: string;
  duration_hrs?: number;
  layovers?: number;
  booking_url: string;
  // Real fares come from `duffel` (live bookable NDC), `serpapi` (Google
  // Flights), `kiwi` (Tequila, opportunistic). `google` is the bare live
  // deep-link (price_usd=0, no fare). Web-snippet + haversine estimates were
  // removed 2026-05-24 — Sky returns a real fare, a real range, or a gap.
  source: "serpapi" | "kiwi" | "duffel" | "google";
  validated?: boolean; // true iff ≥2 real sources agree within 15%
  notes?: string;
}

// Google Flights "price insights" — the typical-range band Google itself
// publishes for a route/date. Real data (not a model guess), so it's a
// legitimate research-grade answer when no bookable offer is in range.
export interface PriceInsights {
  lowestPrice?: number;
  priceLevel?: string; // "low" | "typical" | "high" (Google's assessment)
  typicalLow?: number; // typical_price_range[0]
  typicalHigh?: number; // typical_price_range[1]
}

// What Sky surfaces when it has typical-range intel — the honest "here's the
// ballpark, sourced + dated" answer, distinct from a bookable fare.
export interface FareResearch {
  typicalLow?: number;
  typicalHigh?: number;
  priceLevel?: string;
  lowestSeen?: number;
  asOf: string; // YYYY-MM-DD the figure was pulled
  basis: string; // where the range came from, human-readable
}

export type SkyEvent =
  | { type: "tool"; tool: { id: string; name: string; input: unknown; output?: unknown; status: "running" | "ok" | "error" } }
  | { type: "done"; options: FlightOption[]; note?: string; research?: FareResearch; mode?: "search" | "research" | "gap" }
  | { type: "error"; error: string };

// ─── Date parsing ─────────────────────────────────────────────────────────
const MONTHS_SHORT = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_RE_TXT = MONTHS_SHORT.join("|");

export function parseDepartDate(s: string): string | null {
  if (!s) return null;
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{4})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-15`;
  const lower = s.toLowerCase();
  const monthYear = lower.match(new RegExp(`\\b(${MONTH_RE_TXT})\\w*\\s+(\\d{4})`));
  if (monthYear) {
    const idx = MONTHS_SHORT.indexOf(monthYear[1]);
    return `${monthYear[2]}-${(idx + 1).toString().padStart(2, "0")}-15`;
  }
  return null;
}

// Days from today to the parsed depart date (negative if past, null if unknown).
function daysUntil(dateIso: string | null): number | null {
  if (!dateIso) return null;
  const t = Date.parse(`${dateIso}T00:00:00`);
  if (!Number.isFinite(t)) return null;
  return Math.round((t - Date.now()) / 86_400_000);
}

// YYYY-MM-DD → DD/MM/YYYY for Kiwi's quirky date format.
function isoToKiwiDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function parseIsoDuration(d: string | undefined): number | undefined {
  if (!d) return undefined;
  const m = d.match(/PT(?:(\d+)H)?(?:(\d+)M)?/);
  if (!m) return undefined;
  return parseInt(m[1] || "0", 10) + parseInt(m[2] || "0", 10) / 60;
}

// Normalize cabin_class strings from various source representations.
function normalizeCabin(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const lower = s.toLowerCase().trim();
  if (lower.includes("premium economy") || lower.includes("premium_economy") || lower === "premium") return "premium_economy";
  if (lower.includes("business")) return "business";
  if (lower.includes("first")) return "first";
  if (lower.includes("economy") || lower === "coach" || lower === "main cabin") return "economy";
  return lower;
}

function cabinClassToTravelClassNum(c: string | undefined): number | undefined {
  switch (c) {
    case "economy": return 1;
    case "premium_economy": return 2;
    case "business": return 3;
    case "first": return 4;
    default: return undefined;
  }
}

// SerpAPI Google Flights returns ISO date+time as "2026-06-05 19:25" (local).
// Convert to RFC 8601 local-no-tz "2026-06-05T19:25".
function serpTimeToIso(s: string | undefined): string | undefined {
  if (!s) return undefined;
  // Accept "YYYY-MM-DD HH:MM" or already-ISO inputs.
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}`;
  return s;
}

// ─── IATA resolution (via Duffel /places/suggestions) ────────────────────
// NOTE: this works with ANY Duffel token (test or live) — /places is not a
// price feed, so a sandbox token is fine here.
const iataCache = new Map<string, string | null>();

export async function resolveIata(query: string, duffelToken: string | null): Promise<string | null> {
  const trimmed = query.trim();
  if (/^[A-Z]{3}$/.test(trimmed)) return trimmed;
  if (iataCache.has(trimmed.toLowerCase())) return iataCache.get(trimmed.toLowerCase()) ?? null;
  if (!duffelToken) return null;
  try {
    const r = await fetch(
      `https://api.duffel.com/places/suggestions?query=${encodeURIComponent(trimmed)}`,
      {
        headers: {
          Authorization: `Bearer ${duffelToken}`,
          "Duffel-Version": "v2",
          Accept: "application/json",
        },
      },
    );
    if (!r.ok) {
      iataCache.set(trimmed.toLowerCase(), null);
      return null;
    }
    const j = await r.json();
    const data = j.data || [];
    const cityWithAirports = data.find((p: any) => p.type === "city" && p.airports?.length);
    if (cityWithAirports) {
      const code = cityWithAirports.airports[0].iata_code;
      iataCache.set(trimmed.toLowerCase(), code);
      return code;
    }
    const airport = data.find((p: any) => p.type === "airport" && p.iata_code);
    if (airport) {
      iataCache.set(trimmed.toLowerCase(), airport.iata_code);
      return airport.iata_code;
    }
    iataCache.set(trimmed.toLowerCase(), null);
    return null;
  } catch {
    return null;
  }
}

// ─── Filter options used by source callers ────────────────────────────────
export interface FlightSearchOpts {
  stops?: 0 | 1 | 2;
  include_airlines?: string[];
  exclude_airlines?: string[];
  cabin_class?: "economy" | "premium_economy" | "business" | "first";
}

function sanitizeIataList(arr: string[] | undefined): string[] | undefined {
  if (!arr || !arr.length) return undefined;
  const cleaned = arr
    .map((a) => (a || "").toUpperCase().trim())
    .filter((a) => /^[A-Z0-9]{2,3}$/.test(a));
  return cleaned.length ? cleaned : undefined;
}

// ─── SerpAPI Google Flights ───────────────────────────────────────────────
// Returns both the offers AND Google's price_insights band in one call.
export async function serpApiSearch(
  originIata: string,
  destIata: string,
  date: string,
  opts: FlightSearchOpts = {},
): Promise<{ offers: FlightOption[]; insights?: PriceInsights; refused?: string }> {
  const key = process.env.SERPAPI_KEY;
  if (!key) return { offers: [] };
  if (!(await mayUse("web_search", "serpapi_search", "SerpAPI Google Flights", originIata, destIata, date, opts))) {
    return { offers: [], refused: skyHandsRefusal("serpapi_search", originIata, destIata, date) };
  }
  try {
    const params = new URLSearchParams({
      engine: "google_flights",
      departure_id: originIata,
      arrival_id: destIata,
      outbound_date: date,
      type: "2", // one-way
      currency: "USD",
      hl: "en",
      deep_search: "true", // browser-parity results (was missing → cached/partial set)
      api_key: key,
    });
    if (opts.stops != null) {
      // SerpAPI semantics: 0/missing=any, 1=nonstop, 2=≤1 stop, 3=≤2 stops.
      // Our input semantics: 0=any (default), 1=nonstop only, 2=≤1 stop.
      if (opts.stops === 1) params.set("stops", "1");
      else if (opts.stops === 2) params.set("stops", "2");
    }
    const include = sanitizeIataList(opts.include_airlines);
    const exclude = sanitizeIataList(opts.exclude_airlines);
    // SerpAPI: include_airlines and exclude_airlines are mutually exclusive.
    if (include && include.length) {
      params.set("include_airlines", include.join(","));
    } else if (exclude && exclude.length) {
      params.set("exclude_airlines", exclude.join(","));
    }
    const tc = cabinClassToTravelClassNum(opts.cabin_class);
    if (tc) params.set("travel_class", String(tc));

    const r = await fetch(`https://serpapi.com/search.json?${params}`);
    if (!r.ok) return { offers: [] };
    const j = await r.json();
    const flights = [...(j.best_flights || []), ...(j.other_flights || [])];
    const mapped = flights
      .map((f: any): FlightOption | null => {
        const segs = f.flights || [];
        if (!segs.length || typeof f.price !== "number") return null;
        const first = segs[0];
        const last = segs[segs.length - 1];
        const totalMin = typeof f.total_duration === "number" ? f.total_duration : undefined;
        const bookingUrl = f.booking_token
          ? `https://www.google.com/travel/flights/booking?token=${encodeURIComponent(f.booking_token)}`
          : googleFlightsDeepLink(originIata, destIata, date);

        // Codeshare detection: SerpAPI exposes operating-carrier metadata
        // under various keys depending on the data. Probe a few plausible
        // places so the chat can surface "operated by ___".
        let operatingCarrier: string | undefined;
        const opCandidates = [
          first?.operated_by,
          first?.operating_carrier,
          first?.airplane?.operated_by,
          first?.carrier?.operated_by,
        ].filter((x) => typeof x === "string" && x.trim().length);
        if (opCandidates.length) operatingCarrier = opCandidates[0];

        return {
          price_usd: f.price,
          airline: first?.airline,
          operating_carrier: operatingCarrier,
          flight_number: first?.flight_number,
          depart_time: serpTimeToIso(first?.departure_airport?.time),
          arrive_time: serpTimeToIso(last?.arrival_airport?.time),
          cabin_class: normalizeCabin(first?.travel_class),
          duration_hrs: totalMin ? Number((totalMin / 60).toFixed(1)) : undefined,
          layovers: Math.max(0, segs.length - 1),
          booking_url: bookingUrl,
          source: "serpapi",
        };
      })
      .filter((f: FlightOption | null): f is FlightOption => f !== null);

    // Belt-and-suspenders nonstop filter (SerpAPI's stops param can leak).
    let filtered = mapped;
    if (opts.stops === 1) filtered = filtered.filter((f) => (f.layovers ?? 0) === 0);
    else if (opts.stops === 2) filtered = filtered.filter((f) => (f.layovers ?? 0) <= 1);

    return { offers: filtered.slice(0, 20), insights: parsePriceInsights(j.price_insights) };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[sky.serpapi] error:", e instanceof Error ? e.message : e);
    return { offers: [] };
  }
}

// Back-compat wrapper: callers that only want offers keep working.
export async function serpApiFlightSearch(
  originIata: string,
  destIata: string,
  date: string,
  opts: FlightSearchOpts = {},
): Promise<FlightOption[]> {
  return (await serpApiSearch(originIata, destIata, date, opts)).offers;
}

function parsePriceInsights(pi: any): PriceInsights | undefined {
  if (!pi || typeof pi !== "object") return undefined;
  const range = Array.isArray(pi.typical_price_range) ? pi.typical_price_range : [];
  const out: PriceInsights = {
    lowestPrice: typeof pi.lowest_price === "number" ? pi.lowest_price : undefined,
    priceLevel: typeof pi.price_level === "string" ? pi.price_level : undefined,
    typicalLow: typeof range[0] === "number" ? range[0] : undefined,
    typicalHigh: typeof range[1] === "number" ? range[1] : undefined,
  };
  if (out.lowestPrice == null && out.typicalLow == null && out.typicalHigh == null && !out.priceLevel) {
    return undefined;
  }
  return out;
}

// ─── Duffel (NDC) — REAL bookable fares ───────────────────────────────────
// Only call this with a LIVE token (caller gates on duffel_live_). Returns
// real offers from airline inventory. We hand off booking via the Google
// deep-link (Sky is search/research-only, never books), and stash the Duffel
// offer id in notes for traceability.
export async function duffelFlightSearch(
  originIata: string,
  destIata: string,
  date: string,
  opts: FlightSearchOpts,
  duffelToken: string,
): Promise<FlightOption[]> {
  if (!(await mayUse("flight_search", "duffel_search", "Duffel offers", originIata, destIata, date, opts))) {
    return [];
  }
  try {
    const body: any = {
      data: {
        slices: [{ origin: originIata, destination: destIata, departure_date: date }],
        passengers: [{ type: "adult" }],
      },
    };
    if (opts.cabin_class) body.data.cabin_class = opts.cabin_class;
    if (opts.stops === 1) body.data.max_connections = 0;
    else if (opts.stops === 2) body.data.max_connections = 1;

    const r = await fetch("https://api.duffel.com/air/offer_requests?return_offers=true", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${duffelToken}`,
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      // eslint-disable-next-line no-console
      console.warn("[sky.duffel] HTTP", r.status);
      return [];
    }
    const j = await r.json();
    const offers: any[] = j?.data?.offers || [];
    const include = sanitizeIataList(opts.include_airlines);
    const exclude = sanitizeIataList(opts.exclude_airlines);

    let mapped: FlightOption[] = offers
      .map((o: any): FlightOption | null => {
        const amount = parseFloat(o?.total_amount);
        if (!Number.isFinite(amount)) return null;
        const slice = (o?.slices || [])[0];
        const segs: any[] = slice?.segments || [];
        if (!segs.length) return null;
        const first = segs[0];
        const last = segs[segs.length - 1];
        const mkt = first?.marketing_carrier || o?.owner || {};
        const op = first?.operating_carrier;
        const flightNo = mkt?.iata_code && first?.marketing_carrier_flight_number
          ? `${mkt.iata_code}${first.marketing_carrier_flight_number}`
          : undefined;
        const cur = typeof o?.total_currency === "string" ? o.total_currency : "USD";
        const cabin = first?.passengers?.[0]?.cabin_class;
        const note = [
          cur !== "USD" ? `price in ${cur}` : null,
          o?.id ? `duffel offer ${String(o.id).slice(0, 18)}` : null,
        ].filter(Boolean).join("; ") || undefined;
        return {
          price_usd: Math.round(amount),
          airline: mkt?.name || o?.owner?.name,
          operating_carrier: op?.name && op?.iata_code !== mkt?.iata_code ? op.name : undefined,
          flight_number: flightNo,
          depart_time: typeof first?.departing_at === "string" ? first.departing_at.slice(0, 16) : undefined,
          arrive_time: typeof last?.arriving_at === "string" ? last.arriving_at.slice(0, 16) : undefined,
          cabin_class: normalizeCabin(cabin || opts.cabin_class),
          duration_hrs: parseIsoDuration(slice?.duration),
          layovers: Math.max(0, segs.length - 1),
          booking_url: googleFlightsDeepLink(originIata, destIata, date),
          source: "duffel",
          notes: note,
        };
      })
      .filter((x: FlightOption | null): x is FlightOption => x !== null);

    // Client-side airline filter (Duffel returns all carriers). Filter on the
    // marketing flight-number prefix (= marketing carrier IATA).
    if (include?.length) {
      mapped = mapped.filter((f) => f.flight_number && include.some((c) => f.flight_number!.toUpperCase().startsWith(c)));
    } else if (exclude?.length) {
      mapped = mapped.filter((f) => !f.flight_number || !exclude.some((c) => f.flight_number!.toUpperCase().startsWith(c)));
    }
    if (opts.stops === 1) mapped = mapped.filter((f) => (f.layovers ?? 0) === 0);
    else if (opts.stops === 2) mapped = mapped.filter((f) => (f.layovers ?? 0) <= 1);

    mapped.sort((a, b) => a.price_usd - b.price_usd);
    return mapped.slice(0, 20);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[sky.duffel] error:", e instanceof Error ? e.message : e);
    return [];
  }
}

// ─── Kiwi Tequila (opportunistic) ─────────────────────────────────────────
export async function kiwiFlightSearch(
  originIata: string,
  destIata: string,
  date: string,
  opts: FlightSearchOpts = {},
): Promise<FlightOption[]> {
  const key = process.env.KIWI_TEQUILA_API_KEY;
  if (!key) return [];
  if (!(await mayUse("flight_search", "kiwi_search", "Kiwi Tequila", originIata, destIata, date, opts))) {
    return [];
  }
  try {
    const kiwiDate = isoToKiwiDate(date);
    const params = new URLSearchParams({
      fly_from: originIata,
      fly_to: destIata,
      date_from: kiwiDate,
      date_to: kiwiDate,
      curr: "USD",
      limit: "20",
    });
    if (opts.stops != null) {
      if (opts.stops === 1) params.set("max_stopovers", "0");
      else if (opts.stops === 2) params.set("max_stopovers", "1");
    }
    const include = sanitizeIataList(opts.include_airlines);
    const exclude = sanitizeIataList(opts.exclude_airlines);
    if (include && include.length) {
      params.set("select_airlines", include.join(","));
    } else if (exclude && exclude.length) {
      params.set("select_airlines", exclude.join(","));
      params.set("select_airlines_exclude", "true");
    }
    const cabinMap: Record<string, string> = {
      economy: "M",
      premium_economy: "W",
      business: "C",
      first: "F",
    };
    if (opts.cabin_class && cabinMap[opts.cabin_class]) {
      params.set("selected_cabins", cabinMap[opts.cabin_class]);
    }

    const r = await fetch(`https://api.tequila.kiwi.com/v2/search?${params}`, {
      headers: { apikey: key, Accept: "application/json" },
    });
    if (!r.ok) return [];
    const j = await r.json();
    const data: any[] = Array.isArray(j.data) ? j.data : [];

    const mapped: FlightOption[] = data
      .map((entry): FlightOption | null => {
        const price = typeof entry.price === "number" ? entry.price : Number(entry.price);
        if (!Number.isFinite(price)) return null;
        const route: any[] = Array.isArray(entry.route) ? entry.route : [];
        const first = route[0];
        const last = route[route.length - 1];
        const departIso = first?.local_departure ? String(first.local_departure).replace(/\.000Z?$/, "").slice(0, 16) : undefined;
        const arriveIso = last?.local_arrival ? String(last.local_arrival).replace(/\.000Z?$/, "").slice(0, 16) : undefined;
        const durationSec = typeof entry?.duration?.total === "number" ? entry.duration.total : undefined;
        const layovers = Math.max(0, route.length - 1);
        const airlineCode = first?.airline || (Array.isArray(entry.airlines) ? entry.airlines[0] : undefined);
        const operating = first?.operating_carrier && first.operating_carrier !== first?.airline
          ? first.operating_carrier
          : undefined;
        const flightNumber = first?.airline && first?.flight_no != null
          ? `${first.airline}${first.flight_no}`
          : undefined;
        const cabin = normalizeCabin(first?.fare_category || first?.fare_classes);
        const bookingUrl = typeof entry.deep_link === "string" && entry.deep_link.length
          ? entry.deep_link
          : googleFlightsDeepLink(originIata, destIata, date);
        return {
          price_usd: Math.round(price),
          airline: airlineCode,
          operating_carrier: operating,
          flight_number: flightNumber,
          depart_time: departIso,
          arrive_time: arriveIso,
          cabin_class: cabin,
          duration_hrs: durationSec ? Number((durationSec / 3600).toFixed(1)) : undefined,
          layovers,
          booking_url: bookingUrl,
          source: "kiwi",
        };
      })
      .filter((x): x is FlightOption => x !== null);

    let filtered = mapped;
    if (opts.stops === 1) filtered = filtered.filter((f) => (f.layovers ?? 0) === 0);
    else if (opts.stops === 2) filtered = filtered.filter((f) => (f.layovers ?? 0) <= 1);

    return filtered.slice(0, 20);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[sky.kiwi] error:", e instanceof Error ? e.message : e);
    return [];
  }
}

// ─── URL builders ─────────────────────────────────────────────────────────
export function googleFlightsDeepLink(originIata: string, destIata: string, date: string): string {
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights ${originIata} to ${destIata} on ${date}`)}`;
}
export function googleFlightsSearchUrl(origin: string, dest: string, dateRange: string): string {
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(`flights from ${origin} to ${dest} ${dateRange}`)}`;
}

// ─── De-dup ───────────────────────────────────────────────────────────────
function dedupOptions(opts: FlightOption[]): FlightOption[] {
  const seen = new Map<string, FlightOption>();
  for (const o of opts) {
    const k = `${o.source}|${o.airline ?? ""}|${o.flight_number ?? ""}|${o.price_usd}|${o.layovers ?? ""}|${o.depart_time ?? ""}`;
    if (!seen.has(k)) seen.set(k, o);
  }
  return [...seen.values()];
}

// ─── Cross-validation ─────────────────────────────────────────────────────
// For each real-source option (serpapi | kiwi | duffel), set validated=true
// if another real-source option for the same airline (or same flight_number
// when both have one) has a price within 15%. The Google deep-link never gets
// `validated`.
export function applyCrossValidation(opts: FlightOption[]): FlightOption[] {
  const REAL: ReadonlyArray<FlightOption["source"]> = ["serpapi", "kiwi", "duffel"];
  const isReal = (o: FlightOption) => REAL.includes(o.source);
  const reals = opts.filter(isReal);
  return opts.map((o) => {
    if (!isReal(o)) return o;
    let validated = false;
    for (const other of reals) {
      if (other === o) continue;
      if (other.source === o.source && other.airline === o.airline && other.flight_number === o.flight_number && other.price_usd === o.price_usd) {
        continue; // identical row — skip self
      }
      let matched = false;
      if (o.flight_number && other.flight_number) {
        matched = o.flight_number === other.flight_number;
      } else if (o.airline && other.airline) {
        matched = o.airline.toLowerCase() === other.airline.toLowerCase();
      }
      if (!matched) continue;
      const min = Math.min(o.price_usd, other.price_usd);
      const max = Math.max(o.price_usd, other.price_usd);
      if (min <= 0) continue;
      if ((max - min) / min <= 0.15) {
        validated = true;
        break;
      }
    }
    return validated ? { ...o, validated: true } : o;
  });
}

// ─── Diversify + finalize result list ─────────────────────────────────────
export function buildFinalOptions(args: {
  serpOpts: FlightOption[];
  kiwiOpts: FlightOption[];
  duffelOpts?: FlightOption[];
  googleLink: FlightOption | null;
  hardCap?: number;
}): FlightOption[] {
  const all: FlightOption[] = [
    ...args.serpOpts,
    ...args.kiwiOpts,
    ...(args.duffelOpts || []),
    ...(args.googleLink ? [args.googleLink] : []),
  ];
  const deduped = dedupOptions(all);
  const validated = applyCrossValidation(deduped);

  // Diversified per-source slice: ensure representation from each real source
  // (Duffel + SerpAPI + Kiwi) rather than only the cheapest wherever it landed.
  const PER_SOURCE_CAP = 3;
  const bySource: Record<string, FlightOption[]> = {};
  for (const o of validated) (bySource[o.source] ||= []).push(o);
  for (const k of Object.keys(bySource)) bySource[k].sort((a, b) => a.price_usd - b.price_usd);
  const diversified: FlightOption[] = [
    ...(bySource.duffel || []).slice(0, PER_SOURCE_CAP),
    ...(bySource.serpapi || []).slice(0, PER_SOURCE_CAP),
    ...(bySource.kiwi || []).slice(0, PER_SOURCE_CAP),
    ...(bySource.google || []),
  ];
  diversified.sort((a, b) => {
    if (a.price_usd === 0) return 1;
    if (b.price_usd === 0) return -1;
    return a.price_usd - b.price_usd;
  });
  return diversified.slice(0, args.hardCap ?? 10);
}

// ─── Streaming entry ──────────────────────────────────────────────────────
// Deterministic pipeline: resolve IATA → fire real sources in parallel →
// broaden once if over-filtered → decide search/research/gap → return.
// No LLM in the loop: for flights, deterministic code is more reliable and
// cheaper than wrapping a model around these primitives.
export async function* runSkyStream(input: SkyInput): AsyncGenerator<SkyEvent> {
  const date = parseDepartDate(input.dateRange);
  const notes: string[] = [];

  const serpKey = (process.env.SERPAPI_KEY || "").trim();
  const kiwiKey = (process.env.KIWI_TEQUILA_API_KEY || "").trim();
  const duffelKey = (process.env.DUFFEL_API_KEY || "").trim();
  const duffelToken = duffelKey || null;
  // ONLY a live Duffel token gives real fares. A test token is sandbox data
  // (Duffel Airways, simulated) — we still use it for IATA but NOT for fares.
  const duffelLive = duffelKey.startsWith("duffel_live");
  const noFareKeys = !serpKey && !kiwiKey && !duffelLive;

  yield { type: "tool", tool: { id: "sky-duffel", name: "duffel_offers", input: { origin: input.origin, destination: input.destination, date, cabin_class: input.cabin_class }, status: "running" } };
  yield { type: "tool", tool: { id: "sky-serpapi", name: "google_flights_search", input: { origin: input.origin, destination: input.destination, date, stops: input.stops, include_airlines: input.include_airlines, exclude_airlines: input.exclude_airlines, cabin_class: input.cabin_class }, status: "running" } };
  yield { type: "tool", tool: { id: "sky-kiwi", name: "kiwi_search", input: { origin: input.origin, destination: input.destination, date }, status: "running" } };

  // IATA lookup via Duffel /places (works with any token).
  const [originIata, destIata] = await Promise.all([
    resolveIata(input.origin, duffelToken),
    resolveIata(input.destination, duffelToken),
  ]);

  const canStructured = Boolean(date && originIata && destIata);
  if (date && (!originIata || !destIata)) {
    notes.push(
      `IATA lookup failed for "${!originIata ? input.origin : input.destination}"` +
      (duffelToken ? "" : " (no DUFFEL_API_KEY for place lookup)") +
      " — structured APIs skipped.",
    );
  } else if (!date) {
    notes.push(`Couldn't parse a depart date from "${input.dateRange}" — structured APIs skipped.`);
  }

  const filterOpts: FlightSearchOpts = {
    stops: input.stops,
    include_airlines: input.include_airlines,
    exclude_airlines: input.exclude_airlines,
    cabin_class: input.cabin_class,
  };

  // ── First pass: all real sources in parallel ──
  const [serpRes, kiwiOpts, duffelFirst] = await Promise.all([
    (async () => {
      if (!canStructured || !serpKey) {
        if (canStructured && !serpKey) notes.push("SerpAPI: no API key.");
        return { offers: [] as FlightOption[] } as { offers: FlightOption[]; insights?: PriceInsights };
      }
      const res = await serpApiSearch(originIata!, destIata!, date!, filterOpts);
      if (res.refused) notes.push(`SerpAPI not used: ${res.refused}`);
      else notes.push(res.offers.length ? `SerpAPI: ${res.offers.length} Google Flights results.` : `SerpAPI: no results for ${originIata}→${destIata} on ${date}.`);
      return res;
    })(),
    (async () => {
      if (!canStructured || !kiwiKey) return [] as FlightOption[];
      const offers = await kiwiFlightSearch(originIata!, destIata!, date!, filterOpts);
      const kiwiRefused = offers.length ? undefined : skyHandsRefusal("kiwi_search", originIata!, destIata!, date!);
      if (kiwiRefused) notes.push(`Kiwi not used: ${kiwiRefused}`);
      else if (offers.length) notes.push(`Kiwi: ${offers.length} Tequila results.`);
      return offers;
    })(),
    (async () => {
      if (!canStructured || !duffelLive || !duffelToken) return [] as FlightOption[];
      const offers = await duffelFlightSearch(originIata!, destIata!, date!, filterOpts, duffelToken);
      const duffelRefused = offers.length ? undefined : skyHandsRefusal("duffel_search", originIata!, destIata!, date!);
      if (duffelRefused) notes.push(`Duffel not used: ${duffelRefused}`);
      else notes.push(offers.length ? `Duffel: ${offers.length} live offers.` : `Duffel: no live offers for ${originIata}→${destIata} on ${date}.`);
      return offers;
    })(),
  ]);

  let serpOpts = serpRes.offers;
  let insights = serpRes.insights;
  let duffelOpts = duffelFirst;
  let realCount = serpOpts.length + kiwiOpts.length + duffelOpts.length;

  // ── Broaden once if over-filtering plausibly caused the emptiness ──
  if (realCount === 0 && canStructured && ((input.include_airlines?.length ?? 0) > 0 || input.stops === 1)) {
    const relaxed: FlightSearchOpts = { cabin_class: input.cabin_class }; // drop airline + stops
    const [serp2, duffel2] = await Promise.all([
      serpKey
        ? serpApiSearch(originIata!, destIata!, date!, relaxed)
        : Promise.resolve<{ offers: FlightOption[]; insights?: PriceInsights }>({ offers: [] }),
      duffelLive && duffelToken ? duffelFlightSearch(originIata!, destIata!, date!, relaxed, duffelToken) : Promise.resolve([] as FlightOption[]),
    ]);
    if (serp2.offers.length || duffel2.length) {
      serpOpts = serp2.offers;
      insights = insights ?? serp2.insights;
      duffelOpts = duffel2;
      realCount = serpOpts.length + duffelOpts.length;
      notes.push("Relaxed filters (dropped airline/nonstop) to surface options — see notes on each.");
    }
  }

  // ── Sky's flight team (skiesfix): 4-worker parallel route fan-out ──
  // Flag-gated + fail-soft: only runs when SKY_FLIGHT_TEAM is set AND a live
  // eye exists. It researches direct / via-hub / split-ticket strategies at
  // once (Sky's all-options philosophy) and folds any cheaper real offers it
  // finds into the pool. Never fabricates — every fare is eye-verified.
  if (process.env.SKY_FLIGHT_TEAM && canStructured) {
    try {
      const { runFlightTeam } = await import("./sky-flight-team");
      const team = await runFlightTeam({ originIata: originIata!, destIata: destIata!, date: date!, opts: filterOpts });
      notes.push(...team.notes);
      if (team.brainNote) notes.push(`Sky team brain: ${team.brainNote}`);
      // Fold in cheaper single-leg (direct / through-fare) offers the team found.
      for (const w of team.workers) {
        if (w.strategy.legs.length === 1 && w.perLeg[0]?.best) {
          serpOpts = [...serpOpts, w.perLeg[0].best];
        }
      }
      realCount = serpOpts.length + kiwiOpts.length + duffelOpts.length;
    } catch (e) {
      notes.push(`Sky flight team error: ${e instanceof Error ? e.message : e}`);
    }
  }

  yield { type: "tool", tool: { id: "sky-duffel", name: "duffel_offers", input: { originIata, destIata, date }, output: { count: duffelOpts.length, live: duffelLive }, status: duffelOpts.length ? "ok" : "error" } };
  yield { type: "tool", tool: { id: "sky-serpapi", name: "google_flights_search", input: { originIata, destIata, date }, output: { count: serpOpts.length, insights: !!insights }, status: serpOpts.length ? "ok" : "error" } };
  yield { type: "tool", tool: { id: "sky-kiwi", name: "kiwi_search", input: { originIata, destIata, date }, output: { count: kiwiOpts.length }, status: kiwiOpts.length ? "ok" : "error" } };

  // Canonical Google Flights link — always offered. price_usd=0, NOT a fare.
  const googleLink: FlightOption = {
    price_usd: 0,
    airline: "Google Flights",
    booking_url: googleFlightsSearchUrl(input.origin, input.destination, input.dateRange),
    source: "google",
    notes: "Open the live search to see today's prices",
  };

  // ── Decide what we actually have: search / research / gap ──
  const asOf = new Date().toISOString().slice(0, 10);
  let mode: "search" | "research" | "gap";
  let research: FareResearch | undefined;

  if (realCount > 0) {
    mode = "search";
    if (insights && (insights.typicalLow != null || insights.typicalHigh != null || insights.lowestPrice != null)) {
      research = {
        typicalLow: insights.typicalLow,
        typicalHigh: insights.typicalHigh,
        priceLevel: insights.priceLevel,
        lowestSeen: insights.lowestPrice,
        asOf,
        basis: "Google Flights price insights",
      };
      if (insights.priceLevel) notes.push(`Google rates current fares ${insights.priceLevel.toUpperCase()} vs typical.`);
    }
  } else if (insights && (insights.typicalLow != null || insights.typicalHigh != null)) {
    mode = "research";
    research = {
      typicalLow: insights.typicalLow,
      typicalHigh: insights.typicalHigh,
      priceLevel: insights.priceLevel,
      lowestSeen: insights.lowestPrice,
      asOf,
      basis: "Google Flights price insights (typical range — no bookable offer in range yet)",
    };
    notes.push("No bookable offer surfaced, but Google publishes a typical price range — using that as research, not a live fare.");
  } else {
    mode = "gap";
    if (noFareKeys) {
      notes.push(
        "NO FARE DATA: set SERPAPI_KEY and/or a duffel_live_ DUFFEL_API_KEY in apps/gap_planner/.env. " +
        "SerpAPI free = 100 searches/mo (https://serpapi.com); Duffel is free to integrate, pay only on booking (https://duffel.com).",
      );
    } else if (canStructured) {
      const d = daysUntil(date);
      if (d != null && d > 330) {
        notes.push(`No live fare or typical range for ${originIata}→${destIata} on ${date} — that's ~${Math.round(d / 30)} months out, beyond the window airlines have loaded fares for. Ask Scout for a typical seasonal range, or open the Google Flights link closer to the date.`);
      } else {
        notes.push(`No live fare or typical range for ${originIata}→${destIata} on ${date}. Open the Google Flights link for the live number, or ask Scout for a typical range.`);
      }
    }
  }

  // Duffel test-token transparency.
  if (duffelKey && !duffelLive) {
    notes.push("Duffel token is test/sandbox — skipped as a fare source (would be simulated). Add a duffel_live_ token to enable real bookable Duffel quotes.");
  }

  // Requested-airline-missing warning (only meaningful when we DID get offers).
  if (input.include_airlines?.length && realCount > 0) {
    const want = new Set(input.include_airlines.map((a) => a.toUpperCase()));
    const got = new Set(
      [...serpOpts, ...kiwiOpts, ...duffelOpts]
        .map((o) => (o.flight_number || o.airline || "").toUpperCase().slice(0, 2))
        .filter(Boolean),
    );
    const missing = [...want].filter((w) => ![...got].some((g) => g.startsWith(w)));
    if (missing.length) notes.push(`Requested airline(s) ${missing.join(", ")} not present in real-source results.`);
  }

  const finalOptions = buildFinalOptions({ serpOpts, kiwiOpts, duffelOpts, googleLink });

  yield { type: "done", options: finalOptions, note: notes.join(" · "), research, mode };
}

// Non-stream entry. Collects the streaming pipeline's final result. (The old
// Claude SDK tool-loop in sky-agent.ts is no longer in this path — wrapping a
// model around these primitives added cost without improving retrieval.)
export async function runSky(
  input: SkyInput,
): Promise<{ options: FlightOption[]; note?: string; research?: FareResearch; mode?: "search" | "research" | "gap" }> {
  let options: FlightOption[] = [];
  let note: string | undefined;
  let research: FareResearch | undefined;
  let mode: "search" | "research" | "gap" | undefined;
  for await (const ev of runSkyStream(input)) {
    if (ev.type === "done") {
      options = ev.options;
      note = ev.note;
      research = ev.research;
      mode = ev.mode;
    }
  }
  return { options, note, research, mode };
}
