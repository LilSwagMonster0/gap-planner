"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { ChevronLeft, ChevronRight, CalendarDays, GanttChartSquare } from "lucide-react";
import { CalendarMonthGrid } from "@/components/calendar/CalendarMonthGrid";
import { CalendarTimeline } from "@/components/calendar/CalendarTimeline";
import { CalendarSidebar, type Filters } from "@/components/calendar/CalendarSidebar";
import { deriveEvents, type RawLocation, type RawEdge, type RawTask } from "@/lib/calendar-events";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SPRING_UI, fadeSlideUp } from "@/lib/motion";
import { cn } from "@/lib/utils";

type View = "month" | "timeline";

interface TripData {
  trip: { id: string; name: string; startDate: string; endDate: string };
  locations: RawLocation[];
  edges: RawEdge[];
}

const MONTH_LABEL = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

export default function CalendarPage() {
  const router = useRouter();
  // Memoize so a fresh Date() per render doesn't invalidate downstream memos.
  const today = React.useMemo(() => new Date(), []);
  const [year, setYear] = React.useState(today.getFullYear());
  const [month0, setMonth0] = React.useState(today.getMonth());
  const hydrated = React.useRef(false);
  const [view, setView] = React.useState<View>("month");
  const [filters, setFilters] = React.useState<Filters>({
    stays: true, transits: true, tasks: true, gaps: true,
  });

  // Hydrate UI state from localStorage once. Use functional set so we don't
  // close over stale `filters`. Guard with `hydrated` ref so the persist
  // effect doesn't write defaults BEFORE we've read storage.
  React.useEffect(() => {
    const stored = localStorage.getItem("gp.calendar.state");
    if (stored) {
      try {
        const v = JSON.parse(stored);
        if (typeof v.view === "string") setView(v.view);
        if (v.filters) setFilters((prev) => ({ ...prev, ...v.filters }));
      } catch {}
    }
    hydrated.current = true;
  }, []);
  React.useEffect(() => {
    if (!hydrated.current) return;
    localStorage.setItem("gp.calendar.state", JSON.stringify({ view, filters }));
  }, [view, filters]);

  const { data: trip, isLoading: tripLoading } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    staleTime: 30_000,
  });

  const { data: tasks } = useQuery<RawTask[]>({
    queryKey: ["tasks"],
    queryFn: async () => {
      const r = await fetch("/api/tasks");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const allEvents = React.useMemo(() => {
    if (!trip) return [];
    return deriveEvents({
      locations: trip.locations,
      edges: trip.edges,
      tasks: (tasks || []).filter((t) => t.dueDate),
    });
  }, [trip, tasks]);

  // Trip bounds: earliest stay start → latest stay end. Falls back to a 12-month
  // window around today if no stays have dates.
  const tripBounds = React.useMemo(() => {
    const stays = allEvents.filter((e) => e.kind === "stay") as Array<Extract<typeof allEvents[number], { kind: "stay" }>>;
    if (stays.length === 0) {
      const s = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 6, 1));
      const e = new Date(Date.UTC(today.getFullYear(), today.getMonth() + 6, 1));
      return { start: s, end: e };
    }
    const start = new Date(Math.min(...stays.map((s) => s.start.getTime())));
    const end = new Date(Math.max(...stays.map((s) => s.end.getTime())));
    return { start, end };
  }, [allEvents, today]);

  // Month-scoped events for the sidebar stats.
  const monthRange = React.useMemo(() => ({
    start: new Date(Date.UTC(year, month0, 1)),
    end: new Date(Date.UTC(year, month0 + 1, 1)),
  }), [year, month0]);

  const monthScopedEvents = React.useMemo(() => {
    return allEvents.filter((e) => {
      if (e.kind === "stay") {
        return e.start.getTime() < monthRange.end.getTime() && e.end.getTime() > monthRange.start.getTime();
      }
      return e.date.getTime() >= monthRange.start.getTime() && e.date.getTime() < monthRange.end.getTime();
    });
  }, [allEvents, monthRange]);

  // Whole-trip stay window — used to point an empty month at the trip.
  const staysWindow = React.useMemo(() => {
    const stays = allEvents.filter((e): e is Extract<typeof allEvents[number], { kind: "stay" }> => e.kind === "stay");
    if (stays.length === 0) return null;
    return {
      start: new Date(Math.min(...stays.map((s) => s.start.getTime()))),
      end: new Date(Math.max(...stays.map((s) => s.end.getTime()))),
    };
  }, [allEvents]);

  // In month view, if the current month holds no events but the trip does,
  // offer a jump to the month the trip opens in.
  const jumpTarget = React.useMemo(() => {
    if (view !== "month" || !staysWindow) return null;
    if (monthScopedEvents.length > 0) return null;
    const before = monthRange.start.getTime() < staysWindow.start.getTime();
    const after = monthRange.start.getTime() >= staysWindow.end.getTime();
    if (!before && !after) return null;
    const target = before ? staysWindow.start : new Date(staysWindow.end.getTime() - 86_400_000);
    const days = Math.max(0, Math.ceil((staysWindow.start.getTime() - Date.now()) / 86_400_000));
    return {
      year: target.getUTCFullYear(),
      month0: target.getUTCMonth(),
      before,
      days,
      label: target.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }),
    };
  }, [view, staysWindow, monthScopedEvents, monthRange]);

  const goPrevMonth = () => {
    const d = new Date(Date.UTC(year, month0 - 1, 1));
    setYear(d.getUTCFullYear()); setMonth0(d.getUTCMonth());
  };
  const goNextMonth = () => {
    const d = new Date(Date.UTC(year, month0 + 1, 1));
    setYear(d.getUTCFullYear()); setMonth0(d.getUTCMonth());
  };
  const goToday = () => {
    setYear(today.getFullYear()); setMonth0(today.getMonth());
  };

  // Keyboard navigation
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === "TEXTAREA" || tgt.tagName === "INPUT" || tgt.isContentEditable)) return;
      if (e.key === "ArrowLeft" || e.key === "j") goPrevMonth();
      else if (e.key === "ArrowRight" || e.key === "k") goNextMonth();
      else if (e.key === "t" || e.key === "T") goToday();
      else if (e.key === "m") setView("month");
      else if (e.key === "g") setView("timeline");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month0]);

  // Click a stay bar / city pill → route to its leg deep dive.
  const onSelectLocation = (id: string) => {
    const loc = trip?.locations.find((l) => l.id === id);
    if (!loc) return;
    const targetLegId = loc.parentId || loc.id;
    router.push(`/leg/${targetLegId}`);
  };

  // Click a day cell → its full /day/YYYY-MM-DD page.
  const onDayClick = (date: Date) => {
    const k = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
    router.push(`/day/${k}`);
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-5 md:px-8 md:py-8">
      <div className="mx-auto max-w-7xl">
        <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-eyebrow">calendar</p>
            <h1 className="mt-1 flex items-center gap-2 text-xl text-text">
              <CalendarDays className="h-4 w-4 text-accent-cyan" />
              <span>{view === "month" ? MONTH_LABEL(year, month0) : "Trip Timeline"}</span>
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-1 text-micro text-text-dim">
              <Kbd>←</Kbd><Kbd>→</Kbd><span className="mr-1">month</span>
              <Kbd>T</Kbd><span className="mr-1">today</span>
              <Kbd>M</Kbd><span className="mr-1">grid</span>
              <Kbd>G</Kbd><span>gantt</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="overlay" onClick={goPrevMonth} title="Previous month (←)" aria-label="Previous month">
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <Button variant="overlay" onClick={goToday} title="Today (T)">
              Today
            </Button>
            <Button variant="overlay" onClick={goNextMonth} title="Next month (→)" aria-label="Next month">
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
            <ViewToggle view={view} setView={setView} />
          </div>
        </div>

        {tripLoading ? (
          <CalendarSkeleton />
        ) : (
          <div className="grid gap-4 md:grid-cols-[1fr_18rem]">
            <motion.div key={view} variants={fadeSlideUp} initial="hidden" animate="visible">
              {jumpTarget && (
                <button
                  type="button"
                  onClick={() => { setYear(jumpTarget.year); setMonth0(jumpTarget.month0); }}
                  className="group mb-3 flex w-full items-center justify-between gap-3 rounded-lg border border-line border-l-2 border-l-accent-ice bg-bg-raised px-4 py-3 text-left transition-colors duration-fast ease-out hover:bg-bg-hover"
                >
                  <span className="min-w-0">
                    <span className="text-label text-accent-ice">
                      {jumpTarget.before
                        ? jumpTarget.days > 0 ? `Trip starts in ${jumpTarget.days}d` : "Trip in progress"
                        : "Trip has wrapped"}
                    </span>
                    <span className="mt-0.5 block text-xs text-text-muted">
                      {jumpTarget.before ? `Jump to ${jumpTarget.label}` : `Back to ${jumpTarget.label}`}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-text-dim transition-transform duration-fast ease-out group-hover:translate-x-0.5 group-hover:text-accent-ice" />
                </button>
              )}
              {view === "month" ? (
                <CalendarMonthGrid
                  year={year}
                  month0={month0}
                  events={allEvents}
                  filters={filters}
                  onDayClick={onDayClick}
                  onSelectLocation={onSelectLocation}
                />
              ) : (
                <CalendarTimeline
                  events={allEvents}
                  start={tripBounds.start}
                  end={tripBounds.end}
                  onSelectLocation={onSelectLocation}
                />
              )}
            </motion.div>
            <CalendarSidebar
              events={monthScopedEvents}
              allEvents={allEvents}
              monthLabel={MONTH_LABEL(year, month0)}
              monthRange={monthRange}
              filters={filters}
              setFilters={setFilters}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** Ghost month grid + sidebar cards while /api/trip is in flight — the grid
 *  never renders empty-then-pops. Cell height mirrors the real DayCell so
 *  there is zero layout shift when data lands. */
function CalendarSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_18rem]">
      <div className="overflow-hidden rounded-xl border border-line bg-bg-raised/30">
        <div className="grid grid-cols-7 border-b border-line bg-bg-raised/60">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="flex justify-center px-2 py-2.5">
              <Skeleton className="h-3 w-8" />
            </div>
          ))}
        </div>
        {Array.from({ length: 6 }).map((_, w) => (
          <div key={w} className="grid grid-cols-7 border-b border-line/40 last:border-b-0">
            {Array.from({ length: 7 }).map((_, d) => (
              <div key={d} className="min-h-[150px] border-r border-line/30 px-1.5 pt-1.5 last:border-r-0">
                <Skeleton className="h-4 w-6" />
                {(w === 1 || w === 3) && d % 3 === 0 && <Skeleton className="mt-3 h-4 w-full" />}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="rounded-lg border border-line bg-bg-raised/50 p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-4 w-32" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm border border-line bg-bg-raised px-1 text-micro text-text-muted">
      {children}
    </kbd>
  );
}

function ViewToggle({ view, setView }: { view: View; setView: (v: View) => void }) {
  return (
    <div className="inline-flex rounded-md border border-line bg-bg-raised p-0.5">
      {(["month", "timeline"] as const).map((v) => {
        const active = view === v;
        return (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            className={cn(
              "relative flex items-center gap-1.5 rounded-sm px-2.5 py-1 font-mono text-[11px] uppercase tracking-[.14em] transition-colors duration-fast ease-out",
              active ? "text-accent-cyan" : "text-text-muted hover:text-text",
            )}
            title={v === "month" ? "Month grid (M)" : "Trip Gantt (G)"}
          >
            {active && (
              <motion.span layoutId="calViewPill" className="absolute inset-0 rounded-sm bg-bg-hover" transition={SPRING_UI}>
                <span className="absolute inset-x-1 bottom-0 h-px bg-accent-cyan" aria-hidden />
              </motion.span>
            )}
            {v === "month" ? <CalendarDays className="relative h-3 w-3" /> : <GanttChartSquare className="relative h-3 w-3" />}
            <span className="relative">{v}</span>
          </button>
        );
      })}
    </div>
  );
}
