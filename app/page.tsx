"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { SPRING_SOFT, TWEEN_SLOW, usePrefersReducedMotion } from "@/lib/motion";
import { MODE_COLOR, STATUS_COLOR, MODE_FALLBACK, type TransitMode } from "@/lib/types";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";

// Trip overview — the departure board. One flight-deck strip (countdown,
// burn, insights, next transit), the route ribbon (the year at a glance),
// and what needs doing this week. Insights live in the TabBar bell; tab
// navigation lives in the TabBar. No duplicates here.

interface LocationLite {
  id: string;
  name: string;
  parentId: string | null;
  status: string;
  countryCode: string | null;
  arrivalDate: string | null;
  departureDate: string | null;
}
interface EdgeLite {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  modes: string;
  preferredMode: string | null;
  bookingStatus: string;
}
interface TripData {
  trip: { id: string; name: string };
  locations: LocationLite[];
  edges: EdgeLite[];
}
interface Task {
  id: string; title: string; category: string; priority: string; status: string;
  dueDate: string | null; locationId: string | null; costEstimateUsd?: number | null;
}
interface Insight { id: string; severity: "low" | "med" | "high"; }
interface BudgetResult { totalUsd: number; budgetUsd: number | null; remainingUsd: number | null; }

const DAY_MS = 86_400_000;

/** $12,000 — display dollars with thousands separators (formatUsd has none). */
function fmt$(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

/** "PATAGONIA (EL CHALTÉN / …)" → "PATAGONIA" — ribbon labels want the
 *  place, not the parenthetical. Full name stays in the link title. */
function shortName(name: string): string {
  return name.split(/\s+[—(]/)[0].trim();
}

function fmtDayMonth(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(+d)) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).toUpperCase();
}

export default function PlanDashboard() {
  const { data: trip } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: () => fetch("/api/trip").then(r => r.json()),
  });
  const { data: tasks } = useQuery<Task[]>({
    queryKey: ["tasks"],
    queryFn: () => fetch("/api/tasks").then(r => r.json()),
  });
  const { data: insRaw } = useQuery<{ insights: Insight[] }>({
    queryKey: ["insights"],
    queryFn: () => fetch("/api/insights").then(r => r.ok ? r.json() : { insights: [] }),
    refetchInterval: 30_000,
  });
  const { data: budget } = useQuery<BudgetResult>({
    queryKey: ["budget", "predict", ""],
    queryFn: () => fetch("/api/budget?mode=predict").then(r => r.json()),
  });

  const today = React.useMemo(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }, []);

  const legs = React.useMemo(() => {
    return (trip?.locations ?? [])
      .filter(l => !l.parentId && l.status !== "DROPPED")
      .slice()
      .sort((a, b) => {
        const ad = a.arrivalDate ? +new Date(a.arrivalDate) : Infinity;
        const bd = b.arrivalDate ? +new Date(b.arrivalDate) : Infinity;
        return ad - bd;
      });
  }, [trip]);

  const { tripStart, tripEnd, daysToLaunch, totalDays, dayOfTrip } = React.useMemo(() => {
    const starts = legs.map(l => l.arrivalDate ? new Date(l.arrivalDate).getTime() : null).filter((x): x is number => x != null);
    const ends   = legs.map(l => l.departureDate ? new Date(l.departureDate).getTime() : null).filter((x): x is number => x != null);
    const s = starts.length ? new Date(Math.min(...starts)) : null;
    const e = ends.length ? new Date(Math.max(...ends)) : null;
    const total = (s && e) ? Math.round((e.getTime() - s.getTime()) / DAY_MS) : null;
    const dol = s ? Math.ceil((s.getTime() - today.getTime()) / DAY_MS) : null;
    return {
      tripStart: s, tripEnd: e,
      daysToLaunch: dol,
      totalDays: total,
      dayOfTrip: s && dol != null && dol <= 0 ? Math.floor((today.getTime() - s.getTime()) / DAY_MS) + 1 : null,
    };
  }, [legs, today]);

  const insights = insRaw?.insights ?? [];
  const highCount = insights.filter(i => i.severity === "high").length;

  // Next hop: the transit into the first leg that hasn't started yet.
  const nextHop = React.useMemo(() => {
    const next = legs.find(l => l.arrivalDate && new Date(l.arrivalDate).getTime() > today.getTime());
    if (!next) return null;
    const edge = (trip?.edges ?? []).find(e => e.toLocationId === next.id);
    let mode: string | null = null;
    if (edge) {
      mode = edge.preferredMode;
      if (!mode) {
        try { mode = (JSON.parse(edge.modes) as Array<{ mode?: string }>)[0]?.mode ?? null; } catch { /* noop */ }
      }
    }
    return {
      legId: next.id,
      legName: next.name,
      date: next.arrivalDate,
      mode,
      booked: edge?.bookingStatus === "BOOKED",
      hasEdge: !!edge,
    };
  }, [legs, trip, today]);

  const actThisWeek = React.useMemo(() => {
    return (tasks ?? [])
      .filter(t => t.status !== "DONE" && t.dueDate)
      .map(t => ({ ...t, due: new Date(t.dueDate!).getTime() }))
      .filter(t => t.due >= today.getTime() - DAY_MS && t.due <= today.getTime() + 7 * DAY_MS)
      .sort((a, b) => a.due - b.due || a.priority.localeCompare(b.priority))
      .slice(0, 6);
  }, [tasks, today]);

  const locationById = React.useMemo(() => {
    const m = new Map<string, LocationLite>();
    for (const l of trip?.locations ?? []) m.set(l.id, l);
    return m;
  }, [trip]);

  return (
    <div className="h-full overflow-y-auto px-4 py-5 md:px-6 md:py-8">
      <div className="mx-auto max-w-6xl space-y-4 md:space-y-5">
        {/* Header */}
        <header>
          <p className="text-eyebrow">mission overview</p>
          <div className="mt-1 flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between">
            <h1 className="text-xl text-text">{trip?.trip.name ?? "Gap Year"}</h1>
            <p className="font-mono text-[11px] tracking-[.08em] text-text-muted">
              {tripStart && tripEnd
                ? `${fmtDayMonth(tripStart.toISOString())} ${tripStart.getUTCFullYear()} → ${fmtDayMonth(new Date(tripEnd.getTime() - DAY_MS).toISOString())} ${tripEnd.getUTCFullYear()}${totalDays ? ` · ${totalDays} DAYS` : ""}`
                : "set your trip dates with Compass"}
            </p>
          </div>
        </header>

        {/* Flight-deck strip */}
        <section className="surface-panel grid grid-cols-2 overflow-hidden md:grid-cols-4" aria-label="Flight deck">
          <CountdownCell
            daysToLaunch={daysToLaunch}
            dayOfTrip={dayOfTrip}
            totalDays={totalDays}
            tripStart={tripStart}
            tripEnd={tripEnd}
            today={today}
          />
          <DeckCell className="border-b border-line md:border-b-0 md:border-r">
            <p className="text-label text-text-dim">budget burn</p>
            <p className="text-display mt-2 text-[32px] text-text md:text-[40px]">
              {budget ? fmt$(budget.totalUsd) : "—"}
            </p>
            <BurnDelta budget={budget} />
          </DeckCell>
          <DeckCell className="border-r border-line">
            <p className="text-label text-text-dim">insights</p>
            <p className={cn("text-display mt-2 text-[32px] md:text-[40px]", highCount > 0 ? "text-accent-red" : "text-text")}>
              {insights.length}
            </p>
            <p className="text-micro mt-1.5 text-text-dim">
              {highCount > 0 ? `${highCount} URGENT — OPEN THE BELL` : insights.length > 0 ? "REVIEW IN THE BELL" : "ALL CLEAR"}
            </p>
          </DeckCell>
          <DeckCell>
            <p className="text-label text-text-dim">next transit</p>
            {nextHop ? (
              <>
                <p
                  className="text-display mt-2 truncate text-[32px] md:text-[40px]"
                  style={{ color: nextHop.mode ? (MODE_COLOR[nextHop.mode as TransitMode] ?? MODE_FALLBACK) : undefined }}
                >
                  {nextHop.mode ? nextHop.mode.toUpperCase() : "—"}
                </p>
                <p className="text-micro mt-1.5 truncate text-text-dim">
                  → {nextHop.legName.toUpperCase()} · {fmtDayMonth(nextHop.date)}
                  {nextHop.hasEdge ? (
                    nextHop.booked
                      ? <span className="text-accent-mint"> · BOOKED</span>
                      : <span className="text-accent-amber"> · UNBOOKED</span>
                  ) : (
                    <span className="text-accent-amber"> · NO HOP PLANNED</span>
                  )}
                </p>
              </>
            ) : (
              <>
                <p className="text-display mt-2 text-[32px] text-text-dim md:text-[40px]">—</p>
                <p className="text-micro mt-1.5 text-text-dim">NO UPCOMING HOP</p>
              </>
            )}
          </DeckCell>
        </section>

        {/* Route ribbon — the year at a glance */}
        {legs.length > 1 && (
          <section className="surface-panel px-4 pb-2 pt-4 md:px-6" aria-label="Route ribbon">
            <div className="flex items-baseline justify-between">
              <p className="text-label text-text-dim">route</p>
              <p className="text-micro text-text-dim">
                {legs.length} LEGS{totalDays ? ` · ${totalDays} DAYS` : ""}
              </p>
            </div>
            <RouteRibbon
              legs={legs}
              edges={trip?.edges ?? []}
              locationById={locationById}
              tripStart={tripStart}
              tripEnd={tripEnd}
              today={today}
            />
          </section>
        )}

        {/* Act this week */}
        <section className="surface-panel p-4">
          <div className="mb-2 flex items-baseline justify-between">
            <p className="text-label text-text-dim">act this week</p>
            <Link href="/tasks" className="text-label text-text-dim transition-colors duration-fast ease-out hover:text-text">
              all tasks →
            </Link>
          </div>
          {actThisWeek.length === 0 ? (
            <EmptyState
              eyebrow="Nothing due this week"
              body="Clear horizon. The next deadlines will surface here."
              action={
                <Button size="sm" variant="outline" asChild>
                  <Link href="/tasks">Open tasks <ArrowRight className="h-3 w-3" /></Link>
                </Button>
              }
              className="border-0 bg-transparent py-4"
            />
          ) : (
            <ul className="space-y-1">
              {actThisWeek.map(t => {
                const days = Math.ceil((t.due - today.getTime()) / DAY_MS);
                // Urgency must stay meaningful inside a 7-day window:
                // red = overdue/today, amber = next 3 days, rest neutral.
                const tone = days <= 0 ? "red" : days <= 3 ? "amber" : "none";
                return (
                  <li key={t.id}>
                    <Link
                      href="/tasks"
                      className={cn(
                        "group flex items-center gap-3 rounded-md border-l-2 bg-bg-raised px-3 py-2.5 transition-[background-color,transform,border-color] duration-fast ease-out hover:translate-x-0.5 hover:bg-bg-hover",
                        tone === "red" ? "border-l-accent-red" : tone === "amber" ? "border-l-accent-amber" : "border-l-line-strong",
                      )}
                    >
                      <span className="flex-1 truncate text-sm text-text">{t.title}</span>
                      <span className="text-micro flex shrink-0 items-center gap-1.5 tabular-nums text-text-dim">
                        <span>{t.category}</span>
                        {t.costEstimateUsd != null && (
                          <>
                            <span className="text-line-strong">·</span>
                            <span>~{fmt$(t.costEstimateUsd)}</span>
                          </>
                        )}
                        <span className="text-line-strong">·</span>
                        <span className={cn(
                          tone === "red" ? "text-accent-red" : tone === "amber" ? "text-accent-amber" : "text-text-muted"
                        )}>
                          {days < 0 ? `${Math.abs(days)}D AGO` : days === 0 ? "TODAY" : `T-${days}D`}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/* ── Flight-deck cells ─────────────────────────────────────────────── */

function DeckCell({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("relative min-w-0 p-4 md:p-5", className)}>{children}</div>;
}

/** T-count cell — the one glow on the page, with a live per-second tick. */
function CountdownCell({
  daysToLaunch, dayOfTrip, totalDays, tripStart, tripEnd, today,
}: {
  daysToLaunch: number | null;
  dayOfTrip: number | null;
  totalDays: number | null;
  tripStart: Date | null;
  tripEnd: Date | null;
  today: Date;
}) {
  const preTrip = daysToLaunch != null && daysToLaunch > 0;
  // Milliseconds to launch, ticked once a second. Numeral and clock both
  // derive from this one value so they can never disagree.
  const [remMs, setRemMs] = React.useState<number | null>(null);

  React.useEffect(() => {
    if (!preTrip || !tripStart) { setRemMs(null); return; }
    const tick = () => setRemMs(Math.max(0, tripStart.getTime() - Date.now()));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [preTrip, tripStart]);

  const dLeft = remMs != null ? Math.floor(remMs / DAY_MS) : daysToLaunch;
  const clock = React.useMemo(() => {
    if (remMs == null) return null;
    const h = Math.floor((remMs % DAY_MS) / 3_600_000);
    const m = Math.floor((remMs % 3_600_000) / 60_000);
    const s = Math.floor((remMs % 60_000) / 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `T-${pad(h)}:${pad(m)}:${pad(s)} · ${fmtDayMonth(tripStart?.toISOString())} LAUNCH`;
  }, [remMs, tripStart]);

  const inTrip = dayOfTrip != null && tripEnd != null && today < tripEnd;

  return (
    <DeckCell className="border-b border-r border-line md:border-b-0">
      {/* The single glow on the page — an ice bloom behind the numeral. */}
      <span aria-hidden className="pointer-events-none absolute left-2 top-6 h-16 w-24 rounded-full bg-accent-ice/10 blur-2xl" />
      <p className="text-label text-text-dim">{preTrip ? "t-minus" : inTrip ? "mission day" : "status"}</p>
      {preTrip ? (
        <>
          <p className="text-display mt-2 text-[32px] text-accent-ice md:text-[40px]">
            {dLeft}<span className="ml-1 text-[20px] text-accent-ice/70">d</span>
          </p>
          <p className="text-micro mt-1.5 tabular-nums text-text-muted">{clock ?? " "}</p>
        </>
      ) : inTrip ? (
        <>
          <p className="text-display mt-2 text-[32px] text-accent-ice md:text-[40px]">
            {dayOfTrip}<span className="text-[20px] text-text-dim"> / {totalDays ?? "?"}</span>
          </p>
          <p className="text-micro mt-1.5 text-text-dim">DAYS INTO THE YEAR</p>
        </>
      ) : (
        <>
          <p className="text-display mt-2 text-[32px] text-text-dim md:text-[40px]">—</p>
          <p className="text-micro mt-1.5 text-text-dim">{tripEnd ? "TRIP COMPLETE" : "NO DATES YET"}</p>
        </>
      )}
    </DeckCell>
  );
}

function BurnDelta({ budget }: { budget: BudgetResult | undefined }) {
  if (!budget) return <p className="text-micro mt-1.5 text-text-dim">LOADING…</p>;
  if (budget.budgetUsd == null) {
    return <p className="text-micro mt-1.5 text-text-dim">SET A TARGET VIA COMPASS</p>;
  }
  const ratio = budget.totalUsd / Math.max(1, budget.budgetUsd);
  const over = ratio > 1;
  return (
    <div className="mt-1.5">
      <p className={cn("text-micro tabular-nums", over ? "text-accent-red" : ratio > 0.85 ? "text-accent-amber" : "text-text-dim")}>
        {over
          ? `OVER TARGET BY ${fmt$(budget.totalUsd - budget.budgetUsd)}`
          : `${Math.round(ratio * 100)}% OF ${fmt$(budget.budgetUsd)} TARGET`}
      </p>
      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-bg-base">
        <motion.div
          initial={{ scaleX: 0 }}
          animate={{ scaleX: Math.min(1, ratio) }}
          transition={SPRING_SOFT}
          style={{ transformOrigin: "left" }}
          className={cn("h-full w-full rounded-full",
            over ? "bg-accent-red" : ratio > 0.85 ? "bg-accent-amber" : "bg-accent-ice")}
        />
      </div>
    </div>
  );
}

/* ── Route ribbon ──────────────────────────────────────────────────── */

const RIBBON_X_MIN = 5;   // % — keep first/last labels inside the panel
const RIBBON_X_MAX = 95;

/**
 * The year as a horizontal line: one node per leg positioned by date,
 * joined by mode-colored segments where a hop is booked, pencil-dashed
 * where nothing is planned. Pure SVG + HTML — deliberately not a map.
 */
function RouteRibbon({
  legs, edges, locationById, tripStart, tripEnd, today,
}: {
  legs: LocationLite[];
  edges: EdgeLite[];
  locationById: Map<string, LocationLite>;
  tripStart: Date | null;
  tripEnd: Date | null;
  today: Date;
}) {
  const reduced = usePrefersReducedMotion();

  const nodes = React.useMemo(() => {
    const span = tripStart && tripEnd ? tripEnd.getTime() - tripStart.getTime() : 0;
    return legs.map((l, i) => {
      let t = legs.length === 1 ? 0.5 : i / (legs.length - 1);
      if (span > 0 && l.arrivalDate) {
        t = (new Date(l.arrivalDate).getTime() - tripStart!.getTime()) / span;
      }
      const x = RIBBON_X_MIN + Math.min(1, Math.max(0, t)) * (RIBBON_X_MAX - RIBBON_X_MIN);
      const a = l.arrivalDate ? new Date(l.arrivalDate).getTime() : null;
      const d = l.departureDate ? new Date(l.departureDate).getTime() : null;
      const isHere = a != null && d != null && today.getTime() >= a && today.getTime() < d;
      return { loc: l, x, isHere };
    });
  }, [legs, tripStart, tripEnd, today]);

  // The pulsing node: where you are, or (pre-trip) where you go first.
  const beaconId = React.useMemo(() => {
    const here = nodes.find(n => n.isHere);
    if (here) return here.loc.id;
    const next = nodes.find(n => n.loc.arrivalDate && new Date(n.loc.arrivalDate).getTime() > today.getTime());
    return next?.loc.id ?? null;
  }, [nodes, today]);

  const segments = React.useMemo(() => {
    const out: Array<{ from: number; to: number; color: string; width: number; dash: string | undefined; key: string }> = [];
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i], b = nodes[i + 1];
      const edge = edges.find(e => e.fromLocationId === a.loc.id && e.toLocationId === b.loc.id);
      let mode: string | null = edge?.preferredMode ?? null;
      if (edge && !mode) {
        try { mode = (JSON.parse(edge.modes) as Array<{ mode?: string }>)[0]?.mode ?? null; } catch { /* noop */ }
      }
      const booked = edge?.bookingStatus === "BOOKED";
      out.push({
        key: `${a.loc.id}-${b.loc.id}`,
        from: a.x,
        to: b.x,
        color: booked && mode ? (MODE_COLOR[mode as TransitMode] ?? MODE_FALLBACK) : "var(--line-2)",
        width: booked ? 2 : 1,
        dash: edge ? undefined : "4 5",
      });
    }
    return out;
  }, [nodes, edges]);

  // Silence the unused-var lint while keeping the prop for future hover cards.
  void locationById;

  return (
    <div className="relative h-[120px]">
      <svg className="absolute inset-0 h-full w-full" aria-hidden>
        {segments.map((s, i) => (
          <motion.line
            key={s.key}
            x1={`${s.from}%`} y1="50%" x2={`${s.to}%`} y2="50%"
            stroke={s.color}
            strokeWidth={s.width}
            strokeDasharray={s.dash}
            strokeLinecap="round"
            initial={reduced ? false : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ ...TWEEN_SLOW, delay: reduced ? 0 : 0.1 + i * 0.06 }}
          />
        ))}
      </svg>
      {nodes.map((n, i) => {
        const above = i % 2 === 0;
        const isBeacon = n.loc.id === beaconId;
        return (
          <Link
            key={n.loc.id}
            href={`/leg/${n.loc.id}`}
            title={`${n.loc.name} — open deep dive`}
            className="group absolute top-1/2 -translate-x-1/2 -translate-y-1/2 outline-none"
            style={{ left: `${n.x}%` }}
          >
            <motion.div
              initial={reduced ? false : { opacity: 0, y: above ? 6 : -6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...TWEEN_SLOW, delay: reduced ? 0 : 0.15 + i * 0.05 }}
              className="relative flex flex-col items-center"
            >
              {/* Dot */}
              <span className="relative block h-2.5 w-2.5">
                <span
                  className="absolute inset-0 rounded-full border border-bg-base transition-transform duration-fast ease-out group-hover:scale-125 group-focus-visible:scale-125"
                  style={{ backgroundColor: STATUS_COLOR[n.loc.status as keyof typeof STATUS_COLOR] ?? MODE_FALLBACK }}
                />
                {isBeacon && (
                  <span aria-hidden className="absolute -inset-1.5 animate-pulseSoft rounded-full border border-accent-ice/70" />
                )}
              </span>
              {/* Label — alternates above/below the line to avoid collisions */}
              <span
                className={cn(
                  "absolute left-1/2 w-max max-w-[120px] -translate-x-1/2 text-center",
                  above ? "bottom-full mb-2.5" : "top-full mt-2.5",
                )}
              >
                <span className={cn(
                  "text-micro block truncate transition-colors duration-fast ease-out",
                  isBeacon ? "text-text" : "text-text-muted",
                  "group-hover:text-text group-focus-visible:text-text",
                )}>
                  {shortName(n.loc.name).toUpperCase()}
                </span>
                <span className="text-micro block text-text-dim">
                  {fmtDayMonth(n.loc.arrivalDate) || "TBD"}
                </span>
              </span>
            </motion.div>
          </Link>
        );
      })}
    </div>
  );
}
