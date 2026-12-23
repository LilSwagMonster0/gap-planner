"use client";
import * as React from "react";
import {
  Plane, Bus, Train, Ship, Car, Footprints, ThumbsUp,
  CheckSquare, MapPin, Download, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { categoryIconFor } from "@/components/tasks/CategoryIcon";
import { MODE_COLOR, MODE_FALLBACK } from "@/lib/types";
import { gapDays, stayConflicts, type CalEvent } from "@/lib/calendar-events";

export interface Filters { stays: boolean; transits: boolean; tasks: boolean; gaps: boolean; }

const MODE_ICON: Record<string, React.ElementType> = {
  flight: Plane, bus: Bus, train: Train, ferry: Ship, drive: Car, hitchhike: ThumbsUp, walk: Footprints,
};

export function CalendarSidebar({
  events, allEvents, monthLabel, monthRange, filters, setFilters,
}: {
  events: CalEvent[];                // scoped to current month (unfiltered)
  allEvents: CalEvent[];             // all events across the trip
  monthLabel: string;
  monthRange: { start: Date; end: Date };
  filters: Filters;
  setFilters: (f: Filters) => void;
}) {
  // Stats for the visible month
  const stayDays = React.useMemo(() => {
    let n = 0;
    for (const e of events) {
      if (e.kind !== "stay" || !e.isCountry) continue;
      const s = Math.max(e.start.getTime(), monthRange.start.getTime());
      const en = Math.min(e.end.getTime(), monthRange.end.getTime());
      if (en > s) n += Math.round((en - s) / 86_400_000);
    }
    return n;
  }, [events, monthRange]);

  const staysThisMonth = events.filter((e) => e.kind === "stay");
  const transitsThisMonth = events.filter((e) => e.kind === "transit");
  const transitTotal = transitsThisMonth.reduce((acc, t) => acc + ((t.kind === "transit" && t.cost) || 0), 0);
  const tasksDueThisMonth = events.filter((e) => e.kind === "task");
  const gapCount = React.useMemo(
    () => gapDays(allEvents, monthRange.start, monthRange.end).size,
    [allEvents, monthRange],
  );

  const conflicts = React.useMemo(() => stayConflicts(allEvents), [allEvents]);

  // Next few dated events in the future
  const nextEvent = React.useMemo(() => {
    const now = Date.now();
    const upcoming = allEvents
      .map((e) => {
        const t = e.kind === "stay" ? e.start.getTime() : e.date.getTime();
        return { e, t };
      })
      .filter((x) => x.t > now)
      .sort((a, b) => a.t - b.t);
    return upcoming.slice(0, 4);
  }, [allEvents]);

  const tripStart = React.useMemo(() => {
    const stays = allEvents.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay");
    if (stays.length === 0) return null;
    return new Date(Math.min(...stays.map((s) => s.start.getTime())));
  }, [allEvents]);
  const tripEndExclusive = React.useMemo(() => {
    const stays = allEvents.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay");
    if (stays.length === 0) return null;
    return new Date(Math.max(...stays.map((s) => s.end.getTime())));
  }, [allEvents]);
  // For display, the LAST night of the trip is end - 1 day (end is exclusive).
  const tripLastNight = tripEndExclusive ? new Date(tripEndExclusive.getTime() - 86_400_000) : null;
  const daysToTripStart = tripStart
    ? Math.max(0, Math.ceil((tripStart.getTime() - Date.now()) / 86_400_000))
    : null;
  const tripTotalDays = tripStart && tripEndExclusive
    ? Math.max(0, Math.round((tripEndExclusive.getTime() - tripStart.getTime()) / 86_400_000))
    : null;

  const toggle = (k: keyof Filters) => setFilters({ ...filters, [k]: !filters[k] });

  const filterDefs: Array<{ key: keyof Filters; label: string; count: number }> = [
    { key: "stays", label: "stays", count: staysThisMonth.length },
    { key: "transits", label: "transits", count: transitsThisMonth.length },
    { key: "tasks", label: "tasks", count: tasksDueThisMonth.length },
    { key: "gaps", label: "empty", count: gapCount },
  ];

  return (
    <aside className="space-y-3">
      {/* Trip + month stats — one plate, hairline-divided */}
      <div className="surface-panel">
        {tripStart && (
          <div className="border-b border-line p-4">
            <p className="text-label text-text-dim">trip</p>
            <p className="mt-1 font-mono text-sm tabular-nums text-text">
              {tripStart.toISOString().slice(0, 10)}
              {tripLastNight && <> → {tripLastNight.toISOString().slice(0, 10)}</>}
            </p>
            <p className="mt-1 text-micro uppercase text-text-dim">
              {daysToTripStart != null && daysToTripStart > 0 && (
                <span className="text-accent-ice">T-{daysToTripStart}d · </span>
              )}
              {daysToTripStart === 0 && <span className="text-accent-mint">in progress · </span>}
              {tripTotalDays != null && <>{tripTotalDays} days total</>}
            </p>
          </div>
        )}
        <div className="p-4">
          <p className="text-label text-text-dim">{monthLabel}</p>
          <ul className="mt-2 space-y-1.5 text-sm text-text">
            <li className="flex items-baseline justify-between">
              <span className="flex items-center gap-1.5"><MapPin className="h-3 w-3 text-text-dim" /> nights</span>
              <span className="font-mono tabular-nums">{stayDays}</span>
            </li>
            <li className="flex items-baseline justify-between">
              <span className="flex items-center gap-1.5"><Plane className="h-3 w-3 text-text-dim" /> transits</span>
              <span className="font-mono tabular-nums">{transitsThisMonth.length}</span>
            </li>
            <li className="flex items-baseline justify-between">
              <span className="flex items-center gap-1.5"><span className="w-3 text-center text-text-dim">$</span> transit spend</span>
              <span className="font-mono tabular-nums">${Math.round(transitTotal).toLocaleString()}</span>
            </li>
            <li className="flex items-baseline justify-between">
              <span className="flex items-center gap-1.5"><CheckSquare className="h-3 w-3 text-text-dim" /> tasks due</span>
              <span className="font-mono tabular-nums">{tasksDueThisMonth.length}</span>
            </li>
          </ul>
        </div>
      </div>

      {/* Layer toggles — chips with live counts */}
      <div className="surface-panel p-4">
        <p className="text-label text-text-dim">show</p>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          {filterDefs.map(({ key, label, count }) => (
            <Button
              key={key}
              variant="chip"
              data-active={filters[key]}
              onClick={() => toggle(key)}
              className="justify-between uppercase"
            >
              <span>{label}</span>
              <span className="tabular-nums opacity-70">{count}</span>
            </Button>
          ))}
        </div>
      </div>

      {/* Upcoming — same row anatomy as the tasks list */}
      {nextEvent.length > 0 && (
        <div className="surface-panel p-4">
          <p className="text-label text-text-dim">upcoming</p>
          <ul className="mt-2 space-y-1">
            {nextEvent.map(({ e, t }) => {
              const days = Math.max(0, Math.ceil((t - Date.now()) / 86_400_000));
              let Icon: React.ElementType = MapPin;
              let iconColor: string | undefined;
              if (e.kind === "transit") {
                Icon = MODE_ICON[e.mode] || Bus;
                iconColor = MODE_COLOR[e.mode as keyof typeof MODE_COLOR] || MODE_FALLBACK;
              } else if (e.kind === "task") {
                Icon = categoryIconFor(e.category);
              }
              return (
                <li key={`${e.kind}-${e.id}`} className="flex items-center gap-2 rounded-md border border-line bg-bg-raised px-2 py-1.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border border-line bg-bg-base">
                    <Icon className="h-3 w-3 text-text-dim" style={iconColor ? { color: iconColor } : undefined} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs text-text">
                      {e.kind === "stay" ? `Arrive ${e.title}` : e.kind === "transit" ? `${e.from} → ${e.to}` : e.title}
                    </p>
                    <p className="text-micro uppercase text-text-dim">{new Date(t).toISOString().slice(0, 10)}</p>
                  </div>
                  <span className={"shrink-0 text-micro tabular-nums " + (days <= 7 ? "text-accent-amber" : "text-text-dim")}>
                    {days === 0 ? "today" : `T-${days}d`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Conflicts */}
      {conflicts.length > 0 && (
        <div className="rounded-lg border border-line border-l-2 border-l-accent-red bg-bg-raised p-4">
          <p className="flex items-center gap-1.5 text-label text-accent-red">
            <AlertTriangle className="h-3 w-3" /> conflicts
          </p>
          <ul className="mt-2 space-y-1 text-xs text-text">
            {conflicts.slice(0, 5).map((c, i) => (
              <li key={i}>{c.a} ↔ {c.b}: {c.from.toISOString().slice(0, 10)} → {c.to.toISOString().slice(0, 10)}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Export */}
      <div className="surface-panel flex items-center justify-between p-4">
        <p className="text-label text-text-dim">export</p>
        <Button asChild variant="outline" size="sm">
          <a
            href="/api/ical"
            download="gap-year.ics"
            title="Download .ics — import into Apple Calendar / Google Calendar"
          >
            <Download className="h-3 w-3" /> .ics
          </a>
        </Button>
      </div>
    </aside>
  );
}
