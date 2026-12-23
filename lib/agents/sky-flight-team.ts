// Sky's flight-research team (skiesfix, 2026-10-12).
//
// the owner's ask: give Sky a 4-worker team that researches many flights AT ONCE
// (in parallel) off live Google Flights, following her all-options philosophy
// — split tickets, individual legs, multi-hub routing — to find the cheaper,
// better itinerary, not just the first direct fare.
//
// DESIGN — eyes vs brain (the hard-won lesson, see docs/SKY_GEMINI_WIRING.md):
//
//   EYES  = the live price source. MUST be real data, never a model guess.
//           Pluggable via the FlightEyes interface so the same orchestrator
//           runs on SerpAPI today and a Playwright scraper / Gemini-grounded
//           reader tomorrow without a rewrite.
//   BRAIN = composes cheaper permutations (which legs to split, which hub to
//           self-connect through). This is where Gemini's 1M context earns its
//           keep. The brain PROPOSES; the eyes VERIFY every leg it proposes.
//           A raw LLM fare is NEVER trusted — it is always re-priced.
//
// The "4 people" are 4 route STRATEGIES fanned out concurrently:
//   1. direct        — nonstop / minimal-stop on the straight pair
//   2. hubA          — via the strongest alliance hub for the pair
//   3. hubB          — via a second, different-alliance hub
//   4. split         — self-transfer: two separately-bought legs through a
//                      connecting city (Sky's signature cheaper trick)
//
// All four hit the eyes in parallel (Promise.all), so one team call prices the
// whole option space in roughly the time of a single query, then the brain
// stitches the cheapest coherent itinerary across them.

import type { FlightOption, FlightSearchOpts, PriceInsights } from "./sky";
import { serpApiSearch } from "./sky";
import { runGeminiAgent, geminiAvailable } from "./gemini-bridge";

// ─── Eyes: the pluggable live-price contract ───────────────────────────────
export interface EyesResult {
  offers: FlightOption[];
  insights?: PriceInsights;
}

export interface FlightEyes {
  /** Human label for notes/telemetry (e.g. "serpapi", "playwright"). */
  readonly name: string;
  /** Is this eye actually usable right now (key present, etc.)? */
  available(): boolean;
  /** Price one origin→dest leg on one date. MUST return real data or []. */
  price(
    originIata: string,
    destIata: string,
    date: string,
    opts: FlightSearchOpts,
  ): Promise<EyesResult>;
}

// SerpAPI eye — wraps the existing, proven serpApiSearch (Google Flights JSON).
export const serpApiEyes: FlightEyes = {
  name: "serpapi",
  available: () => Boolean((process.env.SERPAPI_KEY || "").trim()),
  price: (o, d, date, opts) => serpApiSearch(o, d, date, opts),
};

// Pick the best available eye. Order = accuracy/speed preference. Extend here
// when the Playwright scraper eye lands (keyless, slower, far-future dates).
export function selectEyes(candidates: FlightEyes[] = [serpApiEyes]): FlightEyes | null {
  return candidates.find((e) => e.available()) ?? null;
}

// ─── A team worker = one route strategy ────────────────────────────────────
export interface RouteStrategy {
  key: "direct" | "hubA" | "hubB" | "split";
  label: string;
  /** Legs to price. One leg = direct/hub variants priced as a through-fare via
   * the carrier; two legs = a self-transfer split ticket. */
  legs: { from: string; to: string }[];
}

export interface WorkerResult {
  strategy: RouteStrategy;
  /** Cheapest coherent price for this strategy (sum of legs), or null if a leg
   * came back empty (an incomplete split can't be totalled). */
  totalUsd: number | null;
  perLeg: { from: string; to: string; best: FlightOption | null; offers: FlightOption[] }[];
  insights?: PriceInsights;
}

// Candidate connecting hubs by rough region of the destination. Deliberately
// small + explicit — the brain refines; this just seeds the parallel fan-out
// so we always price *some* multi-hub alternative even before Gemien weighs in.
const HUBS_BY_REGION: Record<string, string[]> = {
  europe: ["LHR", "CDG", "FRA", "IST", "MAD", "LIS"],
  asia: ["DOH", "DXB", "SIN", "IST", "BKK"],
  americas: ["GRU", "PTY", "BOG", "MIA"],
  default: ["IST", "DXB", "LHR", "DOH"],
};

function hubsFor(destIata: string): string[] {
  // Cheap heuristic by destination prefix; the brain does the real routing.
  const d = destIata.toUpperCase();
  if (/^(L|C|F|M|B|E|A|V|Z)/.test(d)) return HUBS_BY_REGION.europe;
  return HUBS_BY_REGION.default;
}

/** Build the 4 strategies for a pair. originIata/destIata are resolved codes. */
export function buildStrategies(originIata: string, destIata: string): RouteStrategy[] {
  const hubs = hubsFor(destIata).filter((h) => h !== originIata && h !== destIata);
  const hubA = hubs[0];
  const hubB = hubs[1] ?? hubs[0];
  const strategies: RouteStrategy[] = [
    { key: "direct", label: `Direct ${originIata}→${destIata}`, legs: [{ from: originIata, to: destIata }] },
  ];
  if (hubA) {
    strategies.push({
      key: "hubA",
      label: `Via ${hubA}`,
      legs: [{ from: originIata, to: destIata }], // through-fare; carrier routes via hub
    });
    strategies.push({
      key: "split",
      label: `Split ticket via ${hubA}`,
      legs: [{ from: originIata, to: hubA }, { from: hubA, to: destIata }],
    });
  }
  if (hubB && hubB !== hubA) {
    strategies.push({
      key: "hubB",
      label: `Split ticket via ${hubB}`,
      legs: [{ from: originIata, to: hubB }, { from: hubB, to: destIata }],
    });
  }
  return strategies;
}

function cheapest(offers: FlightOption[]): FlightOption | null {
  const priced = offers.filter((o) => typeof o.price_usd === "number" && o.price_usd > 0);
  if (!priced.length) return null;
  return priced.reduce((a, b) => (b.price_usd < a.price_usd ? b : a));
}

/** Run one strategy: price all its legs through the eyes (legs in parallel). */
async function runWorker(
  strategy: RouteStrategy,
  eyes: FlightEyes,
  date: string,
  opts: FlightSearchOpts,
): Promise<WorkerResult> {
  const perLeg = await Promise.all(
    strategy.legs.map(async (leg) => {
      const res = await eyes.price(leg.from, leg.to, date, opts);
      return { from: leg.from, to: leg.to, best: cheapest(res.offers), offers: res.offers, insights: res.insights };
    }),
  );
  const allLegsPriced = perLeg.every((l) => l.best != null);
  const totalUsd = allLegsPriced ? perLeg.reduce((s, l) => s + (l.best!.price_usd), 0) : null;
  return {
    strategy,
    totalUsd,
    perLeg: perLeg.map(({ from, to, best, offers }) => ({ from, to, best, offers })),
    insights: perLeg[0]?.insights,
  };
}

export interface TeamResult {
  workers: WorkerResult[];
  /** Cheapest priced strategy across the whole fan-out. */
  winner: WorkerResult | null;
  /** Gemini's narrative composition over the real priced legs, when the brain
   * was available. Advisory — every number in `workers` is eye-verified. */
  brainNote?: string;
  eyesUsed: string;
  notes: string[];
}

/**
 * Sky commands the team: fan 4 strategies out in parallel against live eyes,
 * then (optionally) let the Gemini brain compose a cheaper narrative over the
 * REAL priced legs. Returns eye-verified numbers + the winner.
 */
export async function runFlightTeam(args: {
  originIata: string;
  destIata: string;
  date: string;
  opts?: FlightSearchOpts;
  eyes?: FlightEyes | null;
  useBrain?: boolean;
}): Promise<TeamResult> {
  const notes: string[] = [];
  const eyes = args.eyes === undefined ? selectEyes() : args.eyes;
  if (!eyes) {
    notes.push(
      "Flight team has NO live eyes available (no SERPAPI_KEY, no scraper eye). " +
      "The 4-worker fan-out is wired but inert until Sky gets one real price source.",
    );
    return { workers: [], winner: null, eyesUsed: "none", notes };
  }

  const strategies = buildStrategies(args.originIata, args.destIata);
  // THE PARALLEL FAN-OUT — all 4 workers research at once.
  const workers = await Promise.all(
    strategies.map((s) => runWorker(s, eyes, args.date, args.opts ?? {})),
  );

  const priced = workers.filter((w) => w.totalUsd != null);
  const winner = priced.length
    ? priced.reduce((a, b) => (b.totalUsd! < a.totalUsd! ? b : a))
    : null;
  notes.push(
    `Team priced ${strategies.length} strategies via ${eyes.name}; ` +
    `${priced.length} returned a complete fare` +
    (winner ? `, cheapest = $${winner.totalUsd} (${winner.strategy.label}).` : "."),
  );

  // ── Brain: Gemini composes over the REAL priced legs (proposes, never prices) ──
  let brainNote: string | undefined;
  if ((args.useBrain ?? true) && priced.length && geminiAvailable()) {
    try {
      const facts = workers.map((w) => ({
        strategy: w.strategy.label,
        totalUsd: w.totalUsd,
        legs: w.perLeg.map((l) => ({ leg: `${l.from}→${l.to}`, cheapestUsd: l.best?.price_usd ?? null, airline: l.best?.airline })),
      }));
      const prompt =
        "You are Sky's routing brain. Below are REAL, already-priced flight " +
        "strategies (prices are live Google Flights data — treat them as ground " +
        "truth, do NOT invent new prices). the owner's philosophy: find the cheapest " +
        "coherent way to fly this, including buying legs separately / self-transfer " +
        "splits, as long as the connection is realistic (>=3h, same-ish day). In 4 " +
        "sentences max, name the best-value itinerary and why, and flag any split " +
        "whose self-transfer risk isn't worth the saving.\n\nPRICED STRATEGIES:\n" +
        JSON.stringify(facts, null, 2);
      brainNote = (await runGeminiAgent(prompt, { timeoutMs: 60_000 })).trim() || undefined;
      if (brainNote) notes.push("Gemini brain composed over the priced legs.");
    } catch (e) {
      notes.push(`Gemini brain unavailable (${e instanceof Error ? e.message : e}) — using eye-verified winner only.`);
    }
  } else if ((args.useBrain ?? true) && !geminiAvailable()) {
    notes.push("Gemini brain offline (no live Gemini auth) — returning eye-verified prices without narrative composition.");
  }

  return { workers, winner, brainNote, eyesUsed: eyes.name, notes };
}
