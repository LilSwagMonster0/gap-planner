"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { RadarLoader } from "@/components/ui/loader";
import { Skeleton } from "@/components/ui/skeleton";
import { SPRING_POP, TWEEN_MED } from "@/lib/motion";
import {
  Search, Loader2, ExternalLink, Bookmark, BookmarkCheck,
  BedDouble, Plane, Utensils, Mountain, MapPin, ImageOff, Trash2,
  CalendarRange, Star, Clock, Globe2, Check, AlertTriangle, UserCheck, Sparkles,
  Radar, ShieldCheck, ShieldAlert, ShieldX,
} from "lucide-react";

type Kind = "STAY" | "TRANSIT" | "FOOD" | "ACTIVITY";

interface ResearchOption {
  kind: Kind;
  title: string;
  summary: string;
  url: string;
  source: string;
  photoUrl: string | null;
  priceUsd: number | null;
  priceNote: string | null;
  roomTypes: string[];
  availability: string | null;
  dates: string[];
  rating: number | null;
  // synthesized fields (present when LLM synthesis ran)
  pitch?: string;
  highlights?: string[];
  concerns?: string[];
  bestFor?: string;
  priceSummary?: string;
  synthesized?: boolean;
}

interface VerifyResult {
  available: boolean | null;
  prices: { amount: number; raw: string }[];
  lowestUsd: number | null;
  notes: string[];
  blocked: boolean;
  finalUrl: string;
  capturedAt: string;
  ms: number;
  error?: string;
  reason?: string;
}

interface SavedPick {
  id: string;
  kind: Kind;
  title: string;
  summary: string | null;
  url: string;
  photoUrl: string | null;
  priceUsd: number | null;
  source: string | null;
  locationId: string | null;
  savedAt: string;
  archived: boolean;
  taskId: string | null;
  location?: { id: string; name: string; parent?: { name: string } | null } | null;
}

interface LocationLite {
  id: string;
  name: string;
  parentId: string | null;
  arrivalDate: string | null;
  departureDate: string | null;
  countryCode: string | null;
}

const KIND_META: Record<Kind, { label: string; Icon: typeof BedDouble; placeholder: string; tint: string; examples: string[] }> = {
  STAY:     { label: "Stays",      Icon: BedDouble, placeholder: "e.g. dorm bed under $20 with rooftop",       tint: "text-accent-cyan",   examples: ["dorm bed under $20 with rooftop", "quiet guesthouse near the beach", "hostel with a coworking space"] },
  TRANSIT:  { label: "Transit",    Icon: Plane,     placeholder: "e.g. Salvador → Rio overnight bus",          tint: "text-accent-violet", examples: ["overnight bus, reclining seats", "cheapest way north to Fortaleza", "morning ferry across the bay"] },
  FOOD:     { label: "Food",       Icon: Utensils,  placeholder: "e.g. cheap acarajé spots open late",          tint: "text-accent-amber",  examples: ["cheap acarajé open late", "veg-friendly lunch under $8", "best local market breakfast"] },
  ACTIVITY: { label: "Activities", Icon: Mountain,  placeholder: "e.g. Itacaré surf day trip schedule",          tint: "text-accent-mint",   examples: ["surf day trip with rental", "sunrise hike with a guide", "free walking tour, small group"] },
};

function fmtShort(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(+d)) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export default function ResearchPage() {
  const qc = useQueryClient();
  const [kind, setKind] = React.useState<Kind>("STAY");
  const [query, setQuery] = React.useState("");
  const [legId, setLegId] = React.useState<string>("");
  const [cityId, setCityId] = React.useState<string>("");
  const [results, setResults] = React.useState<ResearchOption[] | null>(null);
  const [meta, setMeta] = React.useState<{ note: string | null; locationName: string; dates: { start?: string; end?: string } | null; query: string; synthesized?: boolean; synthesisNote?: string | null; synthesisMs?: number | null } | null>(null);
  // Per-URL verify state. URL → { loading | result }
  const [verifyMap, setVerifyMap] = React.useState<Record<string, { loading: boolean; result?: VerifyResult }>>({});
  const [activeTab, setActiveTab] = React.useState<"search" | "picks">("search");

  const tripQ = useQuery({
    queryKey: ["trip"],
    queryFn: async () => (await fetch("/api/trip")).json(),
  });
  const allLocations: LocationLite[] = tripQ.data?.locations ?? [];
  const legs = React.useMemo(
    () => allLocations
      .filter((l) => !l.parentId)
      .sort((a, b) => {
        const ad = a.arrivalDate ? +new Date(a.arrivalDate) : Infinity;
        const bd = b.arrivalDate ? +new Date(b.arrivalDate) : Infinity;
        return ad - bd;
      }),
    [allLocations],
  );
  const cities = React.useMemo(
    () => legId ? allLocations.filter((l) => l.parentId === legId) : [],
    [allLocations, legId],
  );

  // Pick the active scope — city overrides leg.
  const scope = React.useMemo(() => {
    if (cityId) return allLocations.find((l) => l.id === cityId) || null;
    if (legId) return allLocations.find((l) => l.id === legId) || null;
    return null;
  }, [allLocations, legId, cityId]);

  const scopeDates = React.useMemo(() => {
    if (!scope) return null;
    const leg = scope.parentId ? allLocations.find((l) => l.id === scope.parentId) : scope;
    const start = scope.arrivalDate ?? leg?.arrivalDate ?? null;
    const end = scope.departureDate ?? leg?.departureDate ?? null;
    if (!start && !end) return null;
    return { start, end };
  }, [scope, allLocations]);

  const picksQ = useQuery<{ picks: SavedPick[] }>({
    queryKey: ["picks"],
    queryFn: async () => (await fetch("/api/picks")).json(),
  });

  const research = useMutation({
    mutationFn: async () => {
      setMeta(null);
      const r = await fetch("/api/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          query,
          legId: legId || null,
          cityId: cityId || null,
        }),
      });
      return r.json();
    },
    onSuccess: (data) => {
      setResults(data.options || []);
      setVerifyMap({});
      setMeta({
        note: data.note,
        locationName: data.locationName,
        dates: data.dates,
        query: data.query,
        synthesized: data.synthesized,
        synthesisNote: data.synthesisNote,
        synthesisMs: data.synthesisMs,
      });
    },
  });

  const savePick = useMutation({
    mutationFn: async (opt: ResearchOption) => {
      const r = await fetch("/api/picks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...opt,
          // strip non-Pick fields the API doesn't expect
          locationId: cityId || legId || null,
        }),
      });
      return r.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["picks"] }),
  });

  const checkLive = React.useCallback(async (url: string) => {
    setVerifyMap((m) => ({ ...m, [url]: { loading: true } }));
    try {
      const r = await fetch("/api/research/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          dates: scopeDates ? { start: scopeDates.start, end: scopeDates.end } : null,
          guests: 1,
        }),
      });
      const data: VerifyResult = await r.json();
      setVerifyMap((m) => ({ ...m, [url]: { loading: false, result: data } }));
    } catch (e: any) {
      setVerifyMap((m) => ({
        ...m,
        [url]: { loading: false, result: { available: null, prices: [], lowestUsd: null, notes: [], blocked: false, finalUrl: url, capturedAt: new Date().toISOString(), ms: 0, error: String(e?.message || e) } as VerifyResult },
      }));
    }
  }, [scopeDates]);

  const removePick = useMutation({
    mutationFn: async (id: string) => {
      await fetch(`/api/picks/${id}`, { method: "DELETE" });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["picks"] }),
  });

  const savedUrls = React.useMemo(
    () => new Set((picksQ.data?.picks || []).filter((p) => !p.archived).map((p) => p.url)),
    [picksQ.data],
  );

  const visiblePicks = React.useMemo(() => {
    if (!picksQ.data) return [];
    return picksQ.data.picks.filter((p) => !p.archived);
  }, [picksQ.data]);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!research.isPending) research.mutate();
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b border-line bg-bg-raised/40 px-4 py-3 md:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-eyebrow">RESEARCH</h1>
              <p className="mt-0.5 font-mono text-[11px] text-text-muted">
                Pick a leg, ask for stays/transit/food/activities. We pull real prices, dates, and availability — you choose.
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-md border border-line bg-bg-base p-0.5 font-mono text-[10px]">
              {(["search", "picks"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setActiveTab(t)}
                  className={cn("relative rounded px-2.5 py-1 tracking-[.14em] transition-colors duration-fast ease-out",
                    activeTab === t ? "text-text" : "text-text-muted hover:text-text")}
                >
                  {activeTab === t && (
                    <motion.span
                      layoutId="researchTab"
                      className="absolute inset-0 rounded bg-line-strong"
                      transition={SPRING_POP}
                    />
                  )}
                  <span className="relative z-10">
                    {t.toUpperCase()}
                    {t === "picks" && visiblePicks.length > 0 && (
                      <span className="ml-1.5 rounded-sm bg-accent-cyan/20 px-1 text-accent-cyan">
                        {visiblePicks.length}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {activeTab === "search" && (
            <form onSubmit={submit} className="flex flex-col gap-2.5">
              {/* Leg chips */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 font-mono text-[10px] tracking-[.18em] text-text-muted">
                  <Globe2 className="h-3 w-3" /> LEG
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="chip"
                    data-active={!legId}
                    onClick={() => { setLegId(""); setCityId(""); }}
                  >ANY</Button>
                  {legs.map((leg) => (
                    <Button
                      key={leg.id}
                      type="button"
                      variant="chip"
                      data-active={legId === leg.id}
                      onClick={() => { setLegId(leg.id); setCityId(""); }}
                      className="gap-1.5"
                    >
                      {leg.countryCode && <span className="opacity-70">{leg.countryCode}</span>}
                      {leg.name.toUpperCase()}
                      {leg.arrivalDate && (
                        <span className="text-text-dim">{fmtShort(leg.arrivalDate)}</span>
                      )}
                    </Button>
                  ))}
                </div>
              </div>

              {/* City chips (only when a leg is picked) */}
              {legId && cities.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-2 font-mono text-[10px] tracking-[.18em] text-text-muted">
                    <MapPin className="h-3 w-3" /> CITY
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      type="button"
                      variant="chip"
                      data-active={!cityId}
                      onClick={() => setCityId("")}
                    >WHOLE LEG</Button>
                    {cities.map((c) => (
                      <Button
                        key={c.id}
                        type="button"
                        variant="chip"
                        data-active={cityId === c.id}
                        onClick={() => setCityId(c.id)}
                      >
                        {c.name}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {/* Kind pills + date pill */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(Object.keys(KIND_META) as Kind[]).map((k) => {
                  const m = KIND_META[k];
                  const active = kind === k;
                  return (
                    <Button
                      key={k}
                      type="button"
                      variant="chip"
                      data-active={active}
                      onClick={() => setKind(k)}
                      className="gap-1.5"
                    >
                      <m.Icon className={cn("h-3.5 w-3.5", active && m.tint)} />
                      {m.label.toUpperCase()}
                    </Button>
                  );
                })}
                {scopeDates && (
                  <div className="ml-auto flex items-center gap-1.5 rounded-full border border-line bg-bg-base px-2.5 py-1 font-mono text-[10px] tracking-[.14em] text-text-muted">
                    <CalendarRange className="h-3 w-3 text-accent-cyan" />
                    {fmtShort(scopeDates.start)}
                    {scopeDates.end && <>– {fmtShort(scopeDates.end)}</>}
                  </div>
                )}
              </div>

              {/* Search row */}
              <div className="flex flex-col gap-2 md:flex-row">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={KIND_META[kind].placeholder}
                    className="w-full rounded-md border border-line bg-bg-base py-2 pl-9 pr-3 font-mono text-xs text-text placeholder:text-text-dim focus:border-accent-cyan focus:outline-none"
                  />
                </div>
                {/* The page's one CTA — a real scrape run. Solid cyan. */}
                <Button
                  type="submit"
                  disabled={research.isPending}
                  className="min-w-[10.5rem] gap-1.5 border-transparent bg-accent-cyan px-4 py-2 text-[11px] tracking-[.14em] text-bg-base shadow-glow-cyan hover:bg-accent-cyan/90 disabled:opacity-60"
                >
                  {research.isPending ? (
                    <><Loader2 className="h-3.5 w-3.5 animate-spin" /> READING PAGES…</>
                  ) : (
                    <><Search className="h-3.5 w-3.5" /> RESEARCH</>
                  )}
                </Button>
              </div>

              {meta?.query && (
                <div className="flex items-center gap-3 font-mono text-[10px] text-text-dim">
                  <span>query: <span className="text-text-muted">{meta.query}</span></span>
                  {meta.synthesized && (
                    <span className="flex items-center gap-1 text-accent-violet">
                      <Sparkles className="h-2.5 w-2.5" />
                      synthesized by Compass
                      {meta.synthesisMs ? ` · ${(meta.synthesisMs / 1000).toFixed(1)}s` : ""}
                    </span>
                  )}
                  {meta.synthesisNote && !meta.synthesized && (
                    <span className="text-accent-amber">⚠ {meta.synthesisNote}</span>
                  )}
                </div>
              )}
              {meta?.note && (
                <div className="rounded-md border border-accent-amber/40 bg-accent-amber/10 px-3 py-1.5 font-mono text-[11px] text-accent-amber">
                  {meta.note}
                </div>
              )}
            </form>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6">
        <div className="mx-auto max-w-7xl">
          {activeTab === "search" ? (
            <SearchBody
              results={results}
              isPending={research.isPending}
              savedUrls={savedUrls}
              onSave={(o) => savePick.mutate(o)}
              verifyMap={verifyMap}
              onCheckLive={checkLive}
              hasDates={!!scopeDates}
              kind={kind}
              onExample={(q) => setQuery(q)}
            />
          ) : picksQ.isLoading ? (
            <PicksSkeleton />
          ) : (
            <PicksBody picks={visiblePicks} onRemove={(id) => removePick.mutate(id)} />
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Search results ──────────────────────────────────────────────────────
function SearchBody({
  results, isPending, savedUrls, onSave, verifyMap, onCheckLive, hasDates, kind, onExample,
}: {
  results: ResearchOption[] | null;
  isPending: boolean;
  savedUrls: Set<string>;
  onSave: (o: ResearchOption) => void;
  verifyMap: Record<string, { loading: boolean; result?: VerifyResult }>;
  onCheckLive: (url: string) => void;
  hasDates: boolean;
  kind: Kind;
  onExample: (q: string) => void;
}) {
  if (results === null && !isPending) {
    // The kind pills live in the header form — no second copy down here.
    // The static radar frame + example queries make absence feel like a
    // console waiting for a command, not a dead screen.
    return (
      <div className="mx-auto flex max-w-md flex-col items-center py-14">
        <RadarLoader size="sm" className="[&_svg]:animate-none" />
        <p className="text-eyebrow mt-4 text-center">field research</p>
        <p className="mt-2 text-center text-[13px] leading-relaxed text-text-muted">
          Pick a category and a leg above, then hit RESEARCH. We bake your dates
          into the search and pull prices, room types, and availability out of
          the actual pages.
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-1.5">
          {KIND_META[kind].examples.map((ex) => (
            <Button key={ex} type="button" variant="chip" onClick={() => onExample(ex)} className="normal-case tracking-normal">
              {ex}
            </Button>
          ))}
        </div>
      </div>
    );
  }
  if (isPending) {
    return <SearchLoading />;
  }
  if (results && results.length === 0) {
    return (
      <div className="mx-auto max-w-md py-16">
        <EmptyState eyebrow="No results" body="Try a different leg or query." />
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
      {results!.map((opt, i) => (
        <ResultCard
          key={opt.url + i}
          opt={opt}
          index={i}
          saved={savedUrls.has(opt.url)}
          onSave={onSave}
          verify={verifyMap[opt.url]}
          onCheckLive={() => onCheckLive(opt.url)}
          hasDates={hasDates}
        />
      ))}
    </div>
  );
}

function ResultCard({
  opt, index, saved, onSave, verify, onCheckLive, hasDates,
}: {
  opt: ResearchOption; index: number; saved: boolean; onSave: (o: ResearchOption) => void;
  verify?: { loading: boolean; result?: VerifyResult };
  onCheckLive: () => void;
  hasDates: boolean;
}) {
  const [imgError, setImgError] = React.useState(false);
  const meta = KIND_META[opt.kind];
  const Icon = meta.Icon;
  const isSyn = !!opt.synthesized;
  const priceDisplay = opt.priceSummary || opt.priceNote || (opt.priceUsd != null ? `~$${opt.priceUsd}` : null);
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...TWEEN_MED, delay: Math.min(index * 0.035, 0.3) }}
      className="surface-panel group flex flex-col overflow-hidden p-0 transition-[border-color,box-shadow] duration-fast ease-out hover:border-line-strong hover:shadow-2"
    >
      {/* Image — house photo treatment: desaturated, dimmed, hairline. */}
      <div className="relative h-44 w-full overflow-hidden bg-bg-base">
        {opt.photoUrl && !imgError ? (
          <img
            src={opt.photoUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover transition-transform duration-med ease-out [filter:saturate(.85)_brightness(.8)] group-hover:scale-[1.04]"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-text-dim">
            <ImageOff className="h-6 w-6" />
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-line" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-bg-panel via-bg-panel/60 to-transparent" />
        <div className="text-label absolute left-2 top-2 flex items-center gap-1 rounded-sm border border-line bg-bg-base/80 px-1.5 py-0.5 backdrop-blur-sm">
          <Icon className={cn("h-3 w-3", meta.tint)} />
          {meta.label.toUpperCase()}
        </div>
        {priceDisplay && (
          <div className="text-label absolute right-2 top-2 max-w-[60%] rounded-sm border border-accent-cyan/30 bg-accent-cyan/15 px-1.5 py-0.5 font-semibold text-accent-cyan backdrop-blur-sm">
            {priceDisplay}
          </div>
        )}
        {opt.rating != null && (
          <div className="text-micro absolute bottom-2 left-2 flex items-center gap-0.5 rounded-sm border border-line bg-bg-base/80 px-1.5 py-0.5 text-accent-amber backdrop-blur-sm">
            <Star className="h-2.5 w-2.5 fill-accent-amber" /> {opt.rating}
          </div>
        )}
      </div>

      {/* Body */}
      <div className="flex flex-1 flex-col gap-2.5 p-3.5">
        <h3 className="line-clamp-2 text-[15px] font-semibold leading-snug text-text">{opt.title}</h3>

        {/* Synthesized pitch — accent line */}
        {isSyn && opt.pitch && (
          <p className="text-[12px] italic leading-relaxed text-accent-violet">
            "{opt.pitch}"
          </p>
        )}

        {/* Synthesized highlights — bullets with check icon */}
        {isSyn && opt.highlights && opt.highlights.length > 0 && (
          <ul className="flex flex-col gap-1">
            {opt.highlights.map((h, i) => (
              <li key={i} className="flex items-start gap-1.5 font-mono text-[11px] leading-relaxed text-text">
                <Check className="mt-0.5 h-3 w-3 shrink-0 text-accent-mint" />
                <span>{h}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Synthesized concerns — alert list */}
        {isSyn && opt.concerns && opt.concerns.length > 0 && (
          <ul className="flex flex-col gap-1 rounded-sm border border-accent-amber/20 bg-accent-amber/5 px-2 py-1.5">
            {opt.concerns.map((c, i) => (
              <li key={i} className="flex items-start gap-1.5 font-mono text-[10px] leading-relaxed text-accent-amber">
                <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0" />
                <span>{c}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Best for — accent pill */}
        {isSyn && opt.bestFor && (
          <div className="flex items-center gap-1.5 rounded-sm bg-accent-cyan/10 px-2 py-1 font-mono text-[10px] text-accent-cyan">
            <UserCheck className="h-3 w-3 shrink-0" />
            <span className="truncate">Best for: {opt.bestFor}</span>
          </div>
        )}

        {/* Fallback when synthesis unavailable — show snippet */}
        {!isSyn && opt.summary && (
          <p className="line-clamp-3 font-mono text-[11px] leading-relaxed text-text-muted">
            {opt.summary}
          </p>
        )}
        {!isSyn && opt.roomTypes.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {opt.roomTypes.map((t) => (
              <span key={t} className="rounded-sm bg-bg-base px-1.5 py-0.5 font-mono text-[10px] tracking-[.1em] text-text-muted">
                {t.toUpperCase()}
              </span>
            ))}
          </div>
        )}
        {!isSyn && opt.availability && (
          <div className="flex items-start gap-1.5 rounded-sm border border-accent-mint/20 bg-accent-mint/5 px-2 py-1 font-mono text-[10px] leading-relaxed text-accent-mint">
            <Clock className="mt-0.5 h-2.5 w-2.5 shrink-0" />
            <span className="line-clamp-2">{opt.availability}</span>
          </div>
        )}

        {/* Verify panel — shows live availability chip after Check Live */}
        <VerifyPanel verify={verify} hasDates={hasDates} />

        <div className="mt-auto flex items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onCheckLive}
            disabled={verify?.loading}
            title={hasDates ? "Open the page in a headless browser with your dates and scrape live availability" : "Pick a leg (with dates) first, then check live"}
            className={cn(
              "gap-1.5 tracking-[.14em]",
              verify?.loading && "border-accent-violet/40 bg-accent-violet/10 text-accent-violet",
            )}
          >
            {verify?.loading ? (
              <><Loader2 className="h-3 w-3 animate-spin" /> CHECKING…</>
            ) : verify?.result ? (
              <><Radar className="h-3 w-3" /> RECHECK</>
            ) : (
              <><Radar className="h-3 w-3" /> CHECK LIVE</>
            )}
          </Button>
          <Button size="sm" variant="outline" asChild className="gap-1.5 tracking-[.14em] text-text-muted hover:text-text">
            <a href={opt.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3 w-3" />
              {opt.source || "OPEN"}
            </a>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={saved ? "booked" : "default"}
            onClick={() => onSave(opt)}
            disabled={saved}
            // Saved is a confirmation, not a greyed-out action.
            className={cn("ml-auto gap-1.5 tracking-[.14em]", saved && "disabled:opacity-100")}
          >
            {saved ? (
              <><BookmarkCheck className="h-3 w-3" /> SAVED</>
            ) : (
              <><Bookmark className="h-3 w-3" /> SAVE</>
            )}
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

function VerifyPanel({
  verify, hasDates,
}: { verify?: { loading: boolean; result?: VerifyResult }; hasDates: boolean }) {
  if (!verify || (!verify.loading && !verify.result)) return null;
  if (verify.loading) {
    return (
      <div className="flex items-center gap-1.5 rounded-sm border border-accent-violet/30 bg-accent-violet/5 px-2 py-1.5 font-mono text-[10px] text-accent-violet">
        <Loader2 className="h-3 w-3 animate-spin" />
        Opening page with your dates… (~10–15s)
      </div>
    );
  }
  const r = verify.result!;
  if (r.error) {
    return (
      <div className="flex items-center gap-1.5 rounded-sm border border-accent-red/30 bg-accent-red/5 px-2 py-1.5 font-mono text-[10px] text-accent-red">
        <ShieldX className="h-3 w-3" /> Verify error: {r.error.slice(0, 80)}
      </div>
    );
  }
  if (r.blocked) {
    return (
      <div className="flex items-center gap-1.5 rounded-sm border border-accent-amber/30 bg-accent-amber/5 px-2 py-1.5 font-mono text-[10px] text-accent-amber">
        <ShieldAlert className="h-3 w-3" /> Site blocked the verifier (captcha). Open the link to check.
      </div>
    );
  }
  const Icon = r.available === false ? ShieldX : r.available === true ? ShieldCheck : ShieldAlert;
  const tint = r.available === false
    ? "border-accent-red/30 bg-accent-red/5 text-accent-red"
    : r.available === true
    ? "border-accent-mint/30 bg-accent-mint/5 text-accent-mint"
    : "border-accent-amber/30 bg-accent-amber/5 text-accent-amber";
  const status = r.available === false ? "Sold out" : r.available === true ? "Available" : "Unclear";
  return (
    <div className={cn("flex flex-col gap-1 rounded-sm border px-2 py-1.5 font-mono text-[10px]", tint)}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold tracking-[.12em]">
          <Icon className="h-3 w-3" /> LIVE: {status.toUpperCase()}
          {hasDates ? "" : " (no dates)"}
        </span>
        {r.lowestUsd != null && (
          <span className="font-semibold">from ${r.lowestUsd}</span>
        )}
      </div>
      {r.prices.length > 1 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {r.prices.slice(0, 6).map((p, i) => (
            <span key={i} className="rounded-sm bg-bg-base/60 px-1 text-[10px] text-text">{p.raw}</span>
          ))}
        </div>
      )}
      {r.available === null && r.reason && (
        <div className="text-text-muted leading-snug pt-0.5">
          {r.reason}
        </div>
      )}
      {r.available !== null && r.notes.length > 0 && (
        <div className="text-text-muted leading-snug pt-0.5">
          {r.notes[0].slice(0, 140)}
        </div>
      )}
      <div className="text-text-dim">scraped {(r.ms / 1000).toFixed(1)}s · {new Date(r.capturedAt).toLocaleTimeString()}</div>
    </div>
  );
}

// Multi-stage loading. Compass is reading pages, the user should know it's
// not just a search-box round-trip.
function SearchLoading() {
  const stages = [
    "Searching the web…",
    "Reading top property pages…",
    "Cross-checking prices and dates…",
    "Synthesizing what matters for the owner…",
    "Writing the cards…",
  ];
  const [stageIdx, setStageIdx] = React.useState(0);
  React.useEffect(() => {
    const id = setInterval(() => setStageIdx((i) => Math.min(i + 1, stages.length - 1)), 6500);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 rounded-md border border-accent-violet/30 bg-accent-violet/5 px-3 py-2 font-mono text-[11px] text-accent-violet">
        <Sparkles className="h-3 w-3 animate-pulse" />
        <span>{stages[stageIdx]}</span>
        <span className="ml-auto text-text-dim">~30–60s while Compass reads</span>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex h-[26rem] flex-col rounded-md border border-line bg-bg-raised/30 p-3 animate-pulse">
            <div className="mb-3 h-44 rounded bg-line/50" />
            <div className="mb-2 h-3 w-3/4 rounded bg-line/50" />
            <div className="mb-1 h-2 w-1/2 rounded bg-line/30" />
            <div className="mb-1 h-2 w-2/3 rounded bg-line/30" />
            <div className="mt-auto h-7 rounded bg-line/40" />
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Saved picks gallery ─────────────────────────────────────────────────
function PicksSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col overflow-hidden rounded-md border border-line">
          <Skeleton className="h-32 w-full rounded-none" />
          <div className="flex flex-col gap-2 p-3">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-2.5 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

function PicksBody({ picks, onRemove }: { picks: SavedPick[]; onRemove: (id: string) => void }) {
  if (picks.length === 0) {
    return (
      <div className="mx-auto max-w-md py-16">
        <EmptyState
          icon={<Bookmark className="h-6 w-6" />}
          eyebrow="No picks yet"
          body="Run a search and tap SAVE on the cards you like."
        />
      </div>
    );
  }
  const byKind: Record<Kind, SavedPick[]> = { STAY: [], TRANSIT: [], FOOD: [], ACTIVITY: [] };
  for (const p of picks) byKind[p.kind].push(p);

  return (
    <div className="flex flex-col gap-6">
      {(Object.keys(byKind) as Kind[]).map((kind) => {
        const items = byKind[kind];
        if (items.length === 0) return null;
        const meta = KIND_META[kind];
        const Icon = meta.Icon;
        return (
          <section key={kind}>
            <h2 className="mb-2 flex items-center gap-2 font-mono text-[11px] tracking-[.18em] text-text-muted">
              <Icon className={cn("h-3.5 w-3.5", meta.tint)} />
              {meta.label.toUpperCase()}
              <span className="text-text-dim">·</span>
              <span className="text-text-dim">{items.length}</span>
            </h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {/* popLayout lets removed cards fade while the grid re-flows. */}
              <AnimatePresence mode="popLayout">
                {items.map((p) => (
                  <SavedCard key={p.id} pick={p} onRemove={onRemove} />
                ))}
              </AnimatePresence>
            </div>
          </section>
        );
      })}
    </div>
  );
}

function SavedCard({ pick, onRemove }: { pick: SavedPick; onRemove: (id: string) => void }) {
  const [imgError, setImgError] = React.useState(false);
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={TWEEN_MED}
      className="surface-panel group flex flex-col overflow-hidden p-0 transition-[border-color,box-shadow] duration-fast ease-out hover:border-line-strong hover:shadow-2"
    >
      <div className="relative h-32 w-full overflow-hidden bg-bg-base">
        {pick.photoUrl && !imgError ? (
          <img
            src={pick.photoUrl}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover [filter:saturate(.85)_brightness(.8)]"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-text-dim">
            <ImageOff className="h-6 w-6" />
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-line" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-bg-panel/90 to-transparent" />
        {pick.priceUsd != null && (
          <div className="text-label absolute right-2 top-2 rounded-sm border border-accent-cyan/30 bg-accent-cyan/15 px-1.5 py-0.5 font-semibold text-accent-cyan backdrop-blur-sm">
            ~${pick.priceUsd}
          </div>
        )}
        <button
          onClick={() => onRemove(pick.id)}
          aria-label="Remove pick"
          className="absolute right-2 bottom-2 rounded-sm bg-accent-red/80 p-1 text-white opacity-0 transition-opacity hover:bg-accent-red group-hover:opacity-100"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <h3 className="line-clamp-2 text-sm font-medium leading-snug text-text">{pick.title}</h3>
        {pick.location && (
          <div className="flex items-center gap-1 font-mono text-[10px] text-text-muted">
            <MapPin className="h-2.5 w-2.5" />
            {pick.location.parent ? `${pick.location.name}, ${pick.location.parent.name}` : pick.location.name}
          </div>
        )}
        {pick.summary && (
          <p className="line-clamp-2 font-mono text-[10px] leading-relaxed text-text-muted">
            {pick.summary}
          </p>
        )}
        <a
          href={pick.url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-auto flex items-center gap-1.5 pt-1 font-mono text-[10px] tracking-[.14em] text-accent-cyan hover:text-accent-cyan/80"
        >
          <ExternalLink className="h-3 w-3" />
          {pick.source || "OPEN"}
        </a>
      </div>
    </motion.div>
  );
}
