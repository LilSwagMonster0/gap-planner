// Sky agent loop — Phase 4.
//
// When ANTHROPIC_API_KEY is present (resolved via anthropic-client), drive
// the flight search through a Claude SDK tool-use loop. The model gets four
// tools: query_google_flights, query_kiwi, cross_validate, done. Hard rules
// in the system prompt forbid inventing flight numbers / times and force
// citation of source. Max 6 iterations.
//
// When the SDK isn't available, run the deterministic pipeline directly:
// SerpAPI + Kiwi + Tavily in parallel → buildFinalOptions (which already
// runs cross-validation). Either path produces the same return shape.

import Anthropic from "@anthropic-ai/sdk";
import { resolveAuth, getAnthropicSDK } from "./anthropic-client";
import { loadPersona } from "./personas";
import { selfPacket } from "./brain-bridge";
import {
  parseDepartDate,
  resolveIata,
  serpApiFlightSearch,
  kiwiFlightSearch,
  applyCrossValidation,
  buildFinalOptions,
  googleFlightsSearchUrl,
  type FlightOption,
  type FlightSearchOpts,
  type SkyInput,
} from "./sky";

// Sky's role contract. Loaded from agents/personas/sky.md via loadPersona
// (canonical source), with the inline fallback below preserved so behavior
// never changes if the persona file is missing.
const SKY_AGENT_SYSTEM_INLINE = `You are Sky, the flight-pricing agent inside the gap_planner stack. Your job: query real flight data sources and return concrete options with prices, airlines, flight numbers, and times.

HARD RULES — these are not optional:
1. NEVER invent flight numbers, depart times, arrive times, airlines, or prices that did not come from a tool response. If a field is missing from the tool output, leave it missing in the final answer — do not fill it in.
2. ALWAYS cite the source for every option you surface. The tool output includes a "source" field on each option; you must preserve it on the way out.
3. When two real sources disagree by more than 15% on the same airline or flight number, surface the disagreement explicitly in the note field — do not silently pick one.
4. If the user requested a specific airline (via include_airlines) and no real source returned that airline, say so in the note. Do not substitute a different airline silently.
5. Tool output is authoritative. The flight_number, depart_time, arrive_time, cabin_class, and operating_carrier fields on tool results are the only source of truth for those values.

WORKFLOW:
- For most queries, call query_google_flights AND query_kiwi in parallel (one assistant turn with both tool_use blocks) to get cross-validation coverage.
- After both real sources return, call cross_validate with the merged options to set the validated flag.
- These are the ONLY price sources. There is no web-snippet or estimate fallback. If neither returns a real fare, call done with an empty options list (the caller appends the live Google Flights link) and a note saying you have no live structured fare — never invent or ballpark a price.
- Then call done with the final ranked list and a short note.

Max 6 tool iterations. If you can't get any real source to return data after 3 attempts, call done with whatever you have and a note explaining the gap.`;

const skySystem = () => loadPersona("sky").trim() || SKY_AGENT_SYSTEM_INLINE;

// Anthropic tools schema. Names match what the system prompt promises.
const SKY_TOOLS: Anthropic.Tool[] = [
  {
    name: "query_google_flights",
    description: "Query SerpAPI Google Flights for real flight options. Returns an array of FlightOption with price_usd, airline, flight_number, depart_time, arrive_time, cabin_class, layovers, duration_hrs, and booking_url. Pass IATA codes for origin and destination if you know them; otherwise pass the city name and the tool will resolve it.",
    input_schema: {
      type: "object",
      properties: {
        origin: { type: "string", description: "IATA code or city name" },
        destination: { type: "string", description: "IATA code or city name" },
        date: { type: "string", description: "YYYY-MM-DD departure date" },
        stops: { type: "number", description: "0=any, 1=nonstop only, 2=≤1 stop", enum: [0, 1, 2] },
        include_airlines: { type: "array", items: { type: "string" }, description: "IATA airline codes to include, e.g. [\"IB\", \"BA\"]" },
        exclude_airlines: { type: "array", items: { type: "string" }, description: "IATA airline codes to exclude (mutually exclusive with include_airlines)" },
        cabin_class: { type: "string", enum: ["economy", "premium_economy", "business", "first"] },
      },
      required: ["origin", "destination", "date"],
    },
  },
  {
    name: "query_kiwi",
    description: "Query Kiwi Tequila API for real flight options. Same return shape as query_google_flights but from a different vendor — use for cross-validation.",
    input_schema: {
      type: "object",
      properties: {
        origin: { type: "string", description: "IATA code or city name" },
        destination: { type: "string", description: "IATA code or city name" },
        date: { type: "string", description: "YYYY-MM-DD departure date" },
        stops: { type: "number", description: "0=any, 1=nonstop only, 2=≤1 stop", enum: [0, 1, 2] },
        include_airlines: { type: "array", items: { type: "string" } },
        exclude_airlines: { type: "array", items: { type: "string" } },
        cabin_class: { type: "string", enum: ["economy", "premium_economy", "business", "first"] },
      },
      required: ["origin", "destination", "date"],
    },
  },
  {
    name: "cross_validate",
    description: "Run cross-validation on a list of FlightOption objects from multiple sources. Sets validated=true on any option for which another source returned the same airline (or flight_number) within 15% price agreement. Returns the same array with the validated flag populated.",
    input_schema: {
      type: "object",
      properties: {
        options: {
          type: "array",
          items: {
            type: "object",
            // Loose schema — pass through whatever the previous tool returned.
          },
        },
      },
      required: ["options"],
    },
  },
  {
    name: "done",
    description: "Terminal tool — call this with the final ranked list of FlightOption objects and an optional note explaining caveats (sources used, disagreement found, missing airlines requested by user, etc).",
    input_schema: {
      type: "object",
      properties: {
        options: {
          type: "array",
          items: { type: "object" },
        },
        note: { type: "string" },
      },
      required: ["options"],
    },
  },
];

// Shared per-call cache for IATA resolution to avoid hitting Duffel /places
// multiple times for the same origin/destination during one agent run.
async function ensureIata(query: string, duffelToken: string | null, cache: Map<string, string | null>): Promise<string | null> {
  const k = query.trim().toLowerCase();
  if (cache.has(k)) return cache.get(k) ?? null;
  const out = await resolveIata(query, duffelToken);
  cache.set(k, out);
  return out;
}

function pickFilterOpts(args: any): FlightSearchOpts {
  return {
    stops: args?.stops as 0 | 1 | 2 | undefined,
    include_airlines: Array.isArray(args?.include_airlines) ? args.include_airlines : undefined,
    exclude_airlines: Array.isArray(args?.exclude_airlines) ? args.exclude_airlines : undefined,
    cabin_class: args?.cabin_class,
  };
}

// Coerce a raw tool-input options array back into FlightOption shape for
// cross_validate / done. Drops any unknown / malformed entries.
function coerceOptions(raw: unknown): FlightOption[] {
  if (!Array.isArray(raw)) return [];
  const allowedSources = new Set(["serpapi", "kiwi", "google"]);
  return raw
    .map((r: any): FlightOption | null => {
      if (!r || typeof r !== "object") return null;
      const price = typeof r.price_usd === "number" ? r.price_usd : Number(r.price_usd);
      if (!Number.isFinite(price)) return null;
      const source = typeof r.source === "string" && allowedSources.has(r.source) ? r.source : null;
      if (!source) return null;
      const url = typeof r.booking_url === "string" ? r.booking_url : "";
      if (!url) return null;
      return {
        price_usd: price,
        airline: typeof r.airline === "string" ? r.airline : undefined,
        operating_carrier: typeof r.operating_carrier === "string" ? r.operating_carrier : undefined,
        flight_number: typeof r.flight_number === "string" ? r.flight_number : undefined,
        depart_time: typeof r.depart_time === "string" ? r.depart_time : undefined,
        arrive_time: typeof r.arrive_time === "string" ? r.arrive_time : undefined,
        cabin_class: typeof r.cabin_class === "string" ? r.cabin_class : undefined,
        duration_hrs: typeof r.duration_hrs === "number" ? r.duration_hrs : undefined,
        layovers: typeof r.layovers === "number" ? r.layovers : undefined,
        booking_url: url,
        source: source as FlightOption["source"],
        validated: typeof r.validated === "boolean" ? r.validated : undefined,
        notes: typeof r.notes === "string" ? r.notes : undefined,
      };
    })
    .filter((x): x is FlightOption => x !== null);
}

// Execute a single tool call and return the result payload (will be
// JSON-stringified into the tool_result content block).
async function execSkyTool(
  name: string,
  args: any,
  ctx: {
    duffelToken: string | null;
    iataCache: Map<string, string | null>;
  },
): Promise<unknown> {
  if (name === "query_google_flights") {
    const date = parseDepartDate(String(args?.date || ""));
    if (!date) return { options: [], error: "could not parse date" };
    const [originIata, destIata] = await Promise.all([
      ensureIata(String(args?.origin || ""), ctx.duffelToken, ctx.iataCache),
      ensureIata(String(args?.destination || ""), ctx.duffelToken, ctx.iataCache),
    ]);
    if (!originIata || !destIata) {
      return { options: [], error: `IATA lookup failed for ${!originIata ? args?.origin : args?.destination}` };
    }
    const opts = pickFilterOpts(args);
    const options = await serpApiFlightSearch(originIata, destIata, date, opts);
    return { options, originIata, destIata, date };
  }
  if (name === "query_kiwi") {
    const date = parseDepartDate(String(args?.date || ""));
    if (!date) return { options: [], error: "could not parse date" };
    const [originIata, destIata] = await Promise.all([
      ensureIata(String(args?.origin || ""), ctx.duffelToken, ctx.iataCache),
      ensureIata(String(args?.destination || ""), ctx.duffelToken, ctx.iataCache),
    ]);
    if (!originIata || !destIata) {
      return { options: [], error: `IATA lookup failed for ${!originIata ? args?.origin : args?.destination}` };
    }
    const opts = pickFilterOpts(args);
    const options = await kiwiFlightSearch(originIata, destIata, date, opts);
    return { options, originIata, destIata, date };
  }
  if (name === "cross_validate") {
    const opts = coerceOptions(args?.options);
    return { options: applyCrossValidation(opts) };
  }
  if (name === "done") {
    // Handled in the loop — but if we reach here, return as-is.
    return { options: coerceOptions(args?.options), note: typeof args?.note === "string" ? args.note : undefined };
  }
  return { error: `unknown tool: ${name}` };
}

// Deterministic pipeline — runs when ANTHROPIC_API_KEY is missing or the
// agent loop bails. Mirrors the runSkyStream gather logic but returns
// directly without the event stream.
async function runDeterministic(input: SkyInput): Promise<{ options: FlightOption[]; note?: string }> {
  const date = parseDepartDate(input.dateRange);
  const notes: string[] = [];

  const serpKey = (process.env.SERPAPI_KEY || "").trim();
  const kiwiKey = (process.env.KIWI_TEQUILA_API_KEY || "").trim();
  const duffelKey = (process.env.DUFFEL_API_KEY || "").trim();
  const noKeys = !serpKey && !kiwiKey;

  const duffelToken = duffelKey || null;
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

  const [serpOpts, kiwiOpts] = await Promise.all([
    (async () => {
      if (!canStructured) return [] as FlightOption[];
      if (!serpKey) { notes.push("SerpAPI: no API key."); return [] as FlightOption[]; }
      const offers = await serpApiFlightSearch(originIata!, destIata!, date!, filterOpts);
      notes.push(offers.length ? `SerpAPI: ${offers.length} results.` : `SerpAPI: no results.`);
      return offers;
    })(),
    (async () => {
      if (!canStructured) return [] as FlightOption[];
      if (!kiwiKey) { notes.push("Kiwi: no API key."); return [] as FlightOption[]; }
      const offers = await kiwiFlightSearch(originIata!, destIata!, date!, filterOpts);
      notes.push(offers.length ? `Kiwi: ${offers.length} results.` : `Kiwi: no results.`);
      return offers;
    })(),
  ]);

  const googleLink: FlightOption = {
    price_usd: 0,
    airline: "Google Flights",
    booking_url: googleFlightsSearchUrl(input.origin, input.destination, input.dateRange),
    source: "google",
    notes: "Open the live search to see today's prices",
  };

  // No structured fare → say so. No web-snippet or haversine fallback.
  const realCount = serpOpts.length + kiwiOpts.length;
  if (realCount === 0) {
    if (noKeys) {
      notes.push("NO REAL FLIGHT DATA: set SERPAPI_KEY or KIWI_TEQUILA_API_KEY in apps/gap_planner/.env.");
    } else {
      notes.push("No live structured fare returned — no real price for this route/date. Use the Google Flights link.");
    }
  }

  // Surface user-requested-airline-missing warning explicitly.
  if (input.include_airlines?.length) {
    const want = new Set(input.include_airlines.map((a) => a.toUpperCase()));
    const got = new Set(
      [...serpOpts, ...kiwiOpts]
        .map((o) => (o.airline || "").toUpperCase().slice(0, 2))
        .filter(Boolean),
    );
    const missing = [...want].filter((w) => ![...got].some((g) => g.startsWith(w)));
    if (missing.length) {
      notes.push(`Requested airline(s) ${missing.join(", ")} not present in real-source results.`);
    }
  }

  const finalOptions = buildFinalOptions({
    serpOpts,
    kiwiOpts,
    googleLink,
  });

  return { options: finalOptions, note: notes.join(" · ") };
}

// Agent-loop variant. Wraps the deterministic primitives in an Anthropic SDK
// tool-use loop. Max 6 iterations. If the model misbehaves, we fall through
// to the deterministic result on the last accumulated tool outputs.
async function runWithAgent(input: SkyInput): Promise<{ options: FlightOption[]; note?: string }> {
  const client = getAnthropicSDK();
  const duffelToken = (process.env.DUFFEL_API_KEY || "").trim() || null;
  const iataCache = new Map<string, string | null>();

  // Surface input concisely so the model knows what to pass to its tools.
  const userBrief = [
    `Find flights:`,
    `  origin: ${input.origin}`,
    `  destination: ${input.destination}`,
    `  dateRange: ${input.dateRange}`,
    input.stops != null ? `  stops: ${input.stops} (${input.stops === 1 ? "nonstop only" : input.stops === 2 ? "≤1 stop" : "any"})` : null,
    input.include_airlines?.length ? `  include_airlines: ${input.include_airlines.join(", ")}` : null,
    input.exclude_airlines?.length ? `  exclude_airlines: ${input.exclude_airlines.join(", ")}` : null,
    input.cabin_class ? `  cabin_class: ${input.cabin_class}` : null,
  ].filter(Boolean).join("\n");

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: userBrief },
  ];

  // Accumulate every option we've seen across the loop so that, if the model
  // never calls `done`, we still have something useful to return.
  const accumulated: FlightOption[] = [];

  // Fetched once, not per-round — self_packet is a network call, and the
  // identity envelope doesn't change mid-turn. Replaces the old hand-copied
  // sol-identity.ts (spinefix).
  const _skyPacket = await selfPacket("sky", { tools: "full" });
  const currentSky = skySystem();
  const _skySystem = _skyPacket.static
    ? `${_skyPacket.static}\n\n---\n\n## Your persona for this turn\n\n${currentSky}`
    : currentSky;

  for (let round = 0; round < 6; round++) {
    let msg: Anthropic.Message;
    try {
      msg = await client.messages.create({
        model: "claude-sonnet-4-5",
        max_tokens: 4096,
        system: _skySystem,
        tools: SKY_TOOLS,
        messages,
      });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[sky-agent] SDK call failed; falling back to deterministic:", e instanceof Error ? e.message : e);
      return runDeterministic(input);
    }

    // If the model ends without a tool call, treat as bail and return what
    // we have via the deterministic finalization.
    if (msg.stop_reason !== "tool_use") {
      break;
    }

    const toolUses = msg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (toolUses.length === 0) break;

    // Did the model call `done`? If so, return its proposed options after
    // a final cross_validate pass to keep the validated flag honest.
    const doneCall = toolUses.find((tu) => tu.name === "done");
    if (doneCall) {
      const args = doneCall.input as any;
      const proposed = coerceOptions(args?.options);
      const validated = applyCrossValidation(proposed);
      // Still want to be sure the canonical google link + estimates show
      // through if the model dropped them. Re-merge through buildFinalOptions.
      const date = parseDepartDate(input.dateRange);
      const googleLink: FlightOption = {
        price_usd: 0,
        airline: "Google Flights",
        booking_url: googleFlightsSearchUrl(input.origin, input.destination, input.dateRange),
        source: "google",
        notes: "Open the live search to see today's prices",
      };
      const splitBySource = { serpapi: [] as FlightOption[], kiwi: [] as FlightOption[] };
      for (const o of validated) {
        if (o.source === "serpapi") splitBySource.serpapi.push(o);
        else if (o.source === "kiwi") splitBySource.kiwi.push(o);
      }
      void date; // (currently unused outside the deterministic path)
      const finalOptions = buildFinalOptions({
        serpOpts: splitBySource.serpapi,
        kiwiOpts: splitBySource.kiwi,
        googleLink,
      });
      return {
        options: finalOptions,
        note: typeof args?.note === "string" ? args.note : undefined,
      };
    }

    // Otherwise: execute every tool the model called this round, then push
    // results back to the assistant. Run in parallel.
    messages.push({ role: "assistant", content: msg.content });

    const results = await Promise.all(
      toolUses.map(async (tu): Promise<Anthropic.ToolResultBlockParam> => {
        try {
          const out = await execSkyTool(tu.name, tu.input, { duffelToken, iataCache });
          // Stash any options we saw for the fallback finalize.
          const maybeOptions = (out as any)?.options;
          if (Array.isArray(maybeOptions)) accumulated.push(...coerceOptions(maybeOptions));
          return {
            type: "tool_result",
            tool_use_id: tu.id,
            content: JSON.stringify(out).slice(0, 60_000),
          };
        } catch (e: any) {
          return {
            type: "tool_result",
            tool_use_id: tu.id,
            content: JSON.stringify({ error: String(e?.message || e) }),
            is_error: true,
          };
        }
      }),
    );

    messages.push({ role: "user", content: results });
  }

  // Loop exhausted without `done`. Finalize from accumulated.
  const validated = applyCrossValidation(accumulated);
  const googleLink: FlightOption = {
    price_usd: 0,
    airline: "Google Flights",
    booking_url: googleFlightsSearchUrl(input.origin, input.destination, input.dateRange),
    source: "google",
    notes: "Open the live search to see today's prices",
  };
  const splitBySource = { serpapi: [] as FlightOption[], kiwi: [] as FlightOption[] };
  for (const o of validated) {
    if (o.source === "serpapi") splitBySource.serpapi.push(o);
    else if (o.source === "kiwi") splitBySource.kiwi.push(o);
  }
  const finalOptions = buildFinalOptions({
    serpOpts: splitBySource.serpapi,
    kiwiOpts: splitBySource.kiwi,
    googleLink,
  });
  return {
    options: finalOptions,
    note: "Sky agent loop did not terminate via done; returning accumulated tool results.",
  };
}

// Public entry. Auth-gated dispatch.
export async function runSkyAgent(input: SkyInput): Promise<{ options: FlightOption[]; note?: string }> {
  const auth = resolveAuth();
  if (auth.mode === "sdk") {
    try {
      return await runWithAgent(input);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[sky-agent] agent path threw; falling back to deterministic:", e instanceof Error ? e.message : e);
      return runDeterministic(input);
    }
  }
  return runDeterministic(input);
}
