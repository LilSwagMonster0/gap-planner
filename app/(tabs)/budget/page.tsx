"use client";
import * as React from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { Wallet, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { SPRING_UI, SPRING_SOFT } from "@/lib/motion";
import { STATUS_COLOR, type LocationStatus } from "@/lib/types";

type Mode = "known" | "predict" | "full_predict";

interface BudgetCategory {
  key: "transport" | "lodging" | "daily" | "fees";
  label: string;
  amountUsd: number;
  coverage?: { covered: number; total: number };
}
interface BudgetLeg {
  id: string;
  name: string;
  countryCode: string;
  arrivalDate: string | null;
  departureDate: string | null;
  nights: number;
  transportUsd: number;
  lodgingUsd: number;
  dailyUsd: number;
  feesUsd: number;
  totalUsd: number;
  warnings: string[];
}
interface BudgetResult {
  mode: Mode;
  budgetUsd: number | null;
  totalUsd: number;
  remainingUsd: number | null;
  categories: BudgetCategory[];
  legs: BudgetLeg[];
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

const MODES: { id: Mode; label: string; sub: string }[] = [
  { id: "known",        label: "Known",        sub: "what's locked in" },
  { id: "predict",      label: "Predict",      sub: "transit + fees" },
  { id: "full_predict", label: "Full Predict", sub: "+ lodging + daily" },
];

const fmtUsd = (n: number | null | undefined): string => {
  if (n == null) return "—";
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(Math.round(n));
  return `${sign}$${v.toLocaleString()}`;
};

interface TripData {
  trip: { id: string; name: string };
  locations: Array<{
    id: string; name: string; parentId: string | null; status: string; orderIndex: number;
    arrivalDate?: string | null; departureDate?: string | null;
  }>;
}

export default function BudgetPage() {
  const [mode, setMode] = React.useState<Mode>("predict");
  // Empty array = "All" (no scope filter). Otherwise = list of leg ids.
  const [scopedLegIds, setScopedLegIds] = React.useState<string[]>([]);

  // Persist scope across reloads.
  React.useEffect(() => {
    const stored = localStorage.getItem("gp.budget.scope");
    if (stored) {
      try { setScopedLegIds(JSON.parse(stored)); } catch {}
    }
  }, []);
  React.useEffect(() => {
    localStorage.setItem("gp.budget.scope", JSON.stringify(scopedLegIds));
  }, [scopedLegIds]);

  // Fetch trip locations for the leg picker + status dots + burn pace window.
  const { data: trip } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    staleTime: 30_000,
  });
  const allLegs = React.useMemo(
    () => (trip?.locations || []).filter((l) => !l.parentId && l.status !== "DROPPED"),
    [trip],
  );
  const statusByLeg = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const l of allLegs) m.set(l.id, l.status);
    return m;
  }, [allLegs]);

  // Trip window for the burn-pace tick.
  const tripWindow = React.useMemo(() => {
    const starts = allLegs.map((l) => l.arrivalDate ? new Date(l.arrivalDate).getTime() : null).filter((t): t is number => t != null);
    const ends = allLegs.map((l) => l.departureDate ? new Date(l.departureDate).getTime() : null).filter((t): t is number => t != null);
    if (!starts.length || !ends.length) return null;
    return { start: Math.min(...starts), end: Math.max(...ends) };
  }, [allLegs]);

  const legsParam = scopedLegIds.length > 0 ? `&legs=${scopedLegIds.join(",")}` : "";
  // keepPreviousData: mode/scope clicks keep the current numbers on screen
  // while the new ones load (a subtle dim signals the refetch) instead of
  // collapsing the whole page. Budget changes only via mutations, which
  // invalidate + broadcast — no poll needed.
  const { data, isFetching, error } = useQuery<BudgetResult>({
    queryKey: ["budget", mode, scopedLegIds.join(",")],
    queryFn: async () => {
      const r = await fetch(`/api/budget?mode=${mode}${legsParam}`);
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    placeholderData: keepPreviousData,
  });

  const toggleLeg = (id: string) => {
    setScopedLegIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-5 md:px-8 md:py-8">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Header */}
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-eyebrow">budget</p>
            <h1 className="mt-1 flex items-center gap-2 text-xl text-text">
              <Wallet className="h-4 w-4 text-accent-cyan" />
              <span>Gap Year Spend</span>
              {scopedLegIds.length > 0 && (
                <span className="ml-2 rounded-md border border-accent-cyan/40 bg-accent-cyan/10 px-2 py-0.5 text-label text-accent-cyan">
                  {scopedLegIds.length} leg{scopedLegIds.length === 1 ? "" : "s"} only
                </span>
              )}
            </h1>
            <p className="mt-1 text-xs text-text-muted">
              {scopedLegIds.length > 0
                ? "Scoped to the legs you picked below. Click \"All\" to see the full trip."
                : "Three lenses on the same trip — what's locked, what you'll spend, what life will cost."}
            </p>
          </div>
          <ModeToggle mode={mode} setMode={setMode} />
        </div>

        {/* Leg-scope chip picker */}
        {allLegs.length > 0 && (
          <LegScopePicker legs={allLegs} scoped={scopedLegIds} onToggle={toggleLeg} onClear={() => setScopedLegIds([])} />
        )}

        {error ? (
          <div className="rounded-md border border-line border-l-2 border-l-accent-red bg-bg-raised p-3 text-xs text-accent-red">
            failed: {String((error as Error).message)}
          </div>
        ) : !data ? (
          <BudgetSkeleton />
        ) : (
          <div className={cn("space-y-5 transition-opacity duration-med ease-out", isFetching && "opacity-60")}>
            <Hero data={data} mode={mode} tripWindow={tripWindow} />
            <CategoryBars data={data} />
            <LegTable data={data} statusByLeg={statusByLeg} />
            <Diagnostics data={data} />
          </div>
        )}
      </div>
    </div>
  );
}

/** First-load ghost of the hero + bars + table. After that, keepPreviousData
 *  means numbers stay on screen through every mode/scope switch. */
function BudgetSkeleton() {
  return (
    <div className="space-y-5">
      <div className="surface-panel p-5">
        <Skeleton className="h-3 w-44" />
        <Skeleton className="mt-3 h-10 w-48" />
        <Skeleton className="mt-2 h-3 w-56" />
        <Skeleton className="mt-4 h-2 w-full rounded-full" />
      </div>
      <div className="surface-panel p-5">
        <Skeleton className="h-3 w-24" />
        <div className="mt-4 space-y-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i}>
              <div className="flex items-center justify-between">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-3 w-16" />
              </div>
              <Skeleton className="mt-2 h-1.5 w-full rounded-full" />
            </div>
          ))}
        </div>
      </div>
      <div className="surface-panel overflow-hidden">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center justify-between border-b border-line px-4 py-3 last:border-0">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3.5 w-20" />
          </div>
        ))}
      </div>
    </div>
  );
}

function LegScopePicker({
  legs, scoped, onToggle, onClear,
}: {
  legs: Array<{ id: string; name: string }>;
  scoped: string[];
  onToggle: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <div className="rounded-lg border border-line bg-bg-raised p-3">
      <p className="mb-2 text-label text-text-dim">scope</p>
      <div className="flex flex-wrap gap-1.5">
        <Button variant="chip" data-active={scoped.length === 0} onClick={onClear} className="uppercase">
          All
        </Button>
        {legs.map((l) => (
          <Button
            key={l.id}
            variant="chip"
            data-active={scoped.includes(l.id)}
            onClick={() => onToggle(l.id)}
            className="uppercase"
          >
            {l.name}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** One bordered container, three segments; the active one gets the bg-hover
 *  fill + a cyan underline that slides via layoutId (same anatomy as the
 *  calendar's MONTH/TIMELINE switch). */
function ModeToggle({ mode, setMode }: { mode: Mode; setMode: (m: Mode) => void }) {
  return (
    <div className="inline-flex rounded-md border border-line bg-bg-raised p-0.5">
      {MODES.map((m) => {
        const active = mode === m.id;
        return (
          <button
            key={m.id}
            type="button"
            onClick={() => setMode(m.id)}
            className={cn(
              "relative rounded-sm px-3 py-1.5 font-mono text-[11px] uppercase tracking-[.14em] transition-colors duration-fast ease-out",
              active ? "text-accent-cyan" : "text-text-muted hover:text-text"
            )}
            title={m.sub}
          >
            {active && (
              <motion.span layoutId="modePill" className="absolute inset-0 rounded-sm bg-bg-hover" transition={SPRING_UI}>
                <span className="absolute inset-x-1 bottom-0 h-px bg-accent-cyan" aria-hidden />
              </motion.span>
            )}
            <span className="relative">{m.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function Hero({ data, mode, tripWindow }: { data: BudgetResult; mode: Mode; tripWindow: { start: number; end: number } | null }) {
  const overBudget = data.remainingUsd != null && data.remainingUsd < 0;
  return (
    <div className="surface-panel p-5">
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-label text-text-dim">
          {mode === "known" ? "actual spend so far" : mode === "predict" ? "predicted hard cost (transit + fees)" : "predicted full cost (everything)"}
        </p>
        {data.budgetUsd != null && (
          <p className="text-label text-text-dim">target {fmtUsd(data.budgetUsd)}</p>
        )}
      </div>
      <div className="mt-2 flex items-baseline gap-3">
        <span className="text-display text-[40px] text-text">{fmtUsd(data.totalUsd)}</span>
        {data.remainingUsd != null && (
          <span className={"font-mono text-sm tabular-nums " + (overBudget ? "text-accent-red" : "text-accent-mint")}>
            {overBudget
              ? <>over by {fmtUsd(-data.remainingUsd)} <AlertTriangle className="mb-0.5 inline h-3.5 w-3.5" /></>
              : <>{fmtUsd(data.remainingUsd)} remaining</>}
          </span>
        )}
      </div>
      {data.budgetUsd == null ? (
        <p className="mt-3 text-[11px] text-text-muted">
          Set a target via Compass: &ldquo;set my budget to $12000&rdquo; — the burn track appears once there is a line to hold.
        </p>
      ) : (
        <BurnTrack totalUsd={data.totalUsd} budgetUsd={data.budgetUsd} tripWindow={tripWindow} />
      )}
    </div>
  );
}

/** THE gap-year budget signal: how much of the line is burned vs where the
 *  trip clock says you should be. Filled bar = spend; tick = pace marker at
 *  trip-elapsed %. Mint when holding the line, amber when burning hot, red
 *  when over; ice before departure (spend is prep, not burn). */
function BurnTrack({ totalUsd, budgetUsd, tripWindow }: { totalUsd: number; budgetUsd: number; tripWindow: { start: number; end: number } | null }) {
  const now = Date.now();
  const ratio = totalUsd / Math.max(1, budgetUsd);
  const over = ratio > 1;

  let elapsed: number | null = null; // 0..1 trip progress
  let preTrip = false;
  let paceLabel = "";
  if (tripWindow) {
    if (now < tripWindow.start) {
      preTrip = true;
      elapsed = 0;
      const days = Math.ceil((tripWindow.start - now) / 86_400_000);
      paceLabel = `departure in ${days}d · burn clock not started`;
    } else {
      elapsed = Math.min(1, (now - tripWindow.start) / Math.max(1, tripWindow.end - tripWindow.start));
      const dayN = Math.floor((now - tripWindow.start) / 86_400_000) + 1;
      const dayTotal = Math.round((tripWindow.end - tripWindow.start) / 86_400_000);
      paceLabel = `pace tick · day ${Math.min(dayN, dayTotal)}/${dayTotal} — should be ≤ ${fmtUsd(budgetUsd * elapsed)}`;
    }
  }

  const hot = elapsed != null && !preTrip && ratio > elapsed + 0.02;
  const fillClass = over
    ? "bg-accent-red"
    : preTrip
      ? "bg-accent-ice"
      : hot
        ? "bg-accent-amber"
        : "bg-accent-mint";

  return (
    <div className="mt-4">
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-bg-base">
        {/* quarter marks so the bar has a scale */}
        {[25, 50, 75].map((p) => (
          <span key={p} className="absolute top-0 h-full w-px bg-line" style={{ left: `${p}%` }} aria-hidden />
        ))}
        {/* Full-width inner bar scaled on transform — never animate width. */}
        <motion.div
          initial={{ scaleX: 0 }}
          animate={{ scaleX: Math.min(1, ratio) }}
          transition={SPRING_SOFT}
          style={{ transformOrigin: "left" }}
          className={cn("h-full w-full rounded-full", fillClass)}
        />
        {/* pace tick */}
        {elapsed != null && (
          <span
            className="absolute top-[-2px] h-[calc(100%+4px)] w-[2px] rounded-full bg-text-muted"
            style={{ left: `calc(${(elapsed * 100).toFixed(2)}% - 1px)` }}
            aria-hidden
          />
        )}
      </div>
      <div className="mt-1.5 flex justify-between gap-4 text-micro uppercase text-text-dim">
        <span>{Math.round(ratio * 100)}% of target</span>
        {over
          ? <span className="text-accent-red">over by {fmtUsd(totalUsd - budgetUsd)}</span>
          : paceLabel
            ? <span className={hot ? "text-accent-amber" : undefined}>{paceLabel}</span>
            : null}
      </div>
    </div>
  );
}

// Category accents: ice/violet/amber/mint — never cyan (cyan = interaction).
const CATEGORY_FILL: Record<BudgetCategory["key"], string> = {
  transport: "bg-accent-ice",
  lodging:   "bg-accent-violet",
  daily:     "bg-accent-amber",
  fees:      "bg-accent-mint",
};

function CategoryBars({ data }: { data: BudgetResult }) {
  const max = Math.max(1, ...data.categories.map((c) => c.amountUsd));
  return (
    <div className="surface-panel p-5">
      <p className="text-label text-text-dim">by category</p>
      <div className="mt-3 space-y-3.5">
        {data.categories.map((c) => {
          const frac = c.amountUsd / max;
          return (
            <div key={c.key}>
              <div className="flex items-baseline justify-between">
                <span className="text-sm text-text">{c.label}</span>
                <div className="flex items-baseline gap-3">
                  {c.coverage && c.coverage.total > 0 && (
                    <span className={"text-micro uppercase tabular-nums " + (c.coverage.covered < c.coverage.total ? "text-text-dim" : "text-text-muted")}>
                      {c.coverage.covered}/{c.coverage.total} priced
                    </span>
                  )}
                  <span className="font-mono text-sm tabular-nums text-text">{fmtUsd(c.amountUsd)}</span>
                </div>
              </div>
              <div className="relative mt-1.5 h-1.5 overflow-hidden rounded-full bg-bg-base">
                {[25, 50, 75].map((p) => (
                  <span key={p} className="absolute top-0 h-full w-px bg-line" style={{ left: `${p}%` }} aria-hidden />
                ))}
                <motion.div
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: frac }}
                  transition={SPRING_SOFT}
                  style={{ transformOrigin: "left" }}
                  className={cn("h-full w-full rounded-full", CATEGORY_FILL[c.key])}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Ghost chip for a cell nothing has priced yet — reads "unpriced", not broken. */
function EstChip() {
  return (
    <span
      className="inline-flex rounded-sm border border-line-strong px-1 py-px text-micro uppercase text-text-dim"
      title="No price yet — ask Compass to estimate it"
    >
      est
    </span>
  );
}

function LegTable({ data, statusByLeg }: { data: BudgetResult; statusByLeg: Map<string, string> }) {
  if (data.legs.length === 0) {
    return <EmptyState eyebrow="No legs yet" body="Tell Compass where you're going." />;
  }
  return (
    <div className="surface-panel overflow-hidden">
      <div className="grid grid-cols-12 gap-2 border-b border-line bg-bg-raised px-4 py-2 text-label text-text-dim">
        <div className="col-span-3">leg</div>
        <div className="col-span-2 text-right">nights</div>
        <div className="col-span-1 text-right">trans</div>
        <div className="col-span-1 text-right">stay</div>
        <div className="col-span-1 text-right">daily</div>
        <div className="col-span-1 text-right">fees</div>
        <div className="col-span-3 text-right">total</div>
      </div>
      {data.legs.map((l) => (
        <LegRow key={l.id} leg={l} status={statusByLeg.get(l.id)} />
      ))}
    </div>
  );
}

function LegRow({ leg, status }: { leg: BudgetLeg; status?: string }) {
  const dot = status ? STATUS_COLOR[status as LocationStatus] : undefined;
  const money = (n: number) =>
    n > 0
      ? <span className="font-mono text-xs tabular-nums">{fmtUsd(n)}</span>
      : <EstChip />;
  return (
    <div className="group grid grid-cols-12 items-center gap-2 border-b border-line px-4 py-2.5 transition-colors duration-fast ease-out last:border-0 hover:bg-bg-hover">
      <div className="col-span-3 flex min-w-0 flex-col">
        <Link
          href={`/leg/${leg.id}`}
          className="truncate text-sm text-text underline-offset-2 transition-colors duration-fast ease-out hover:text-accent-cyan hover:underline"
          title={`${leg.name} — open deep dive`}
        >
          {leg.name}
        </Link>
        <span className="flex items-center gap-1.5 truncate text-micro uppercase text-text-dim">
          {dot && (
            <span
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: dot }}
              title={status}
              aria-hidden
            />
          )}
          {leg.countryCode}
          {leg.warnings.length > 0 && (
            <span className="text-accent-amber" title={leg.warnings.join(" · ")}>
              · {leg.warnings.length} gap{leg.warnings.length === 1 ? "" : "s"}
            </span>
          )}
        </span>
      </div>
      <div className="col-span-2 text-right font-mono text-xs text-text-muted tabular-nums">{leg.nights || "—"}</div>
      <div className="col-span-1 text-right">{money(leg.transportUsd)}</div>
      <div className="col-span-1 text-right">{money(leg.lodgingUsd)}</div>
      <div className="col-span-1 text-right">{money(leg.dailyUsd)}</div>
      <div className="col-span-1 text-right">{money(leg.feesUsd)}</div>
      <div className="col-span-3 text-right font-mono text-sm text-text tabular-nums">{fmtUsd(leg.totalUsd)}</div>
    </div>
  );
}

function Diagnostics({ data }: { data: BudgetResult }) {
  const d = data.diagnostics;
  const issues: string[] = [];
  if (d.edgesTotal > 0 && d.edgesWithCost < d.edgesTotal) {
    issues.push(`${d.edgesTotal - d.edgesWithCost} edge${d.edgesTotal - d.edgesWithCost === 1 ? "" : "s"} have no price — ask Compass to fill them`);
  }
  if (data.mode === "full_predict" && d.legsTotal > 0) {
    if (d.legsWithLodgingPredict < d.legsTotal) issues.push(`${d.legsTotal - d.legsWithLodgingPredict} leg${d.legsTotal - d.legsWithLodgingPredict === 1 ? "" : "s"} missing lodging estimate`);
    if (d.legsWithDailyPredict < d.legsTotal)   issues.push(`${d.legsTotal - d.legsWithDailyPredict} leg${d.legsTotal - d.legsWithDailyPredict === 1 ? "" : "s"} missing daily estimate`);
    if (d.legsWithDates < d.legsTotal)          issues.push(`${d.legsTotal - d.legsWithDates} leg${d.legsTotal - d.legsWithDates === 1 ? "" : "s"} missing dates`);
  }
  if (issues.length === 0) return null;
  return (
    <div className="rounded-lg border border-line border-l-2 border-l-accent-amber bg-bg-raised p-4">
      <p className="flex items-center gap-2 text-label text-accent-amber">
        <AlertTriangle className="h-3 w-3" /> gaps
      </p>
      <ul className="mt-2 space-y-1 text-xs text-text-muted">
        {issues.map((i) => <li key={i}>· {i}</li>)}
      </ul>
    </div>
  );
}
