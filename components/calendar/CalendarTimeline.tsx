"use client";
import * as React from "react";
import { Plane, Bus, Train, Ship, Car, Footprints, ThumbsUp } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { STATUS_COLOR, MODE_COLOR, MODE_FALLBACK, type LocationStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dayKeyOf, daysBetween, type CalEvent } from "@/lib/calendar-events";

const MODE_ICON: Record<string, React.ElementType> = {
  flight: Plane, bus: Bus, train: Train, ferry: Ship, drive: Car, hitchhike: ThumbsUp, walk: Footprints,
};

// Gantt-style timeline. One row per top-level country leg, with sub-cities
// nested as inset rows beneath. Transits are pips on the row of their
// destination. Vertical "today" line.
export function CalendarTimeline({
  events, start, end, onSelectLocation,
}: {
  events: CalEvent[];
  start: Date;
  end: Date;
  onSelectLocation?: (id: string) => void;
}) {
  const totalDays = Math.max(1, daysBetween(start, end));
  const todayKey = React.useMemo(() => {
    const d = new Date();
    return dayKeyOf(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
  }, []);

  // Group stays by parent: top-level country first, then its sub-cities.
  const stays = events.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay");
  const transits = events.filter((e): e is Extract<CalEvent, { kind: "transit" }> => e.kind === "transit");
  const countries = stays
    .filter((s) => s.isCountry)
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  // Position helpers — convert a date to a 0..1 fraction of the timeline window.
  const fracOf = (d: Date): number => {
    const t = (d.getTime() - start.getTime()) / (end.getTime() - start.getTime());
    return Math.max(0, Math.min(1, t));
  };
  const left = (d: Date) => `${(fracOf(d) * 100).toFixed(2)}%`;
  const width = (s: Date, e: Date) => `${((fracOf(e) - fracOf(s)) * 100).toFixed(2)}%`;

  // Generate month tick marks across the top.
  const ticks = React.useMemo(() => {
    const out: Array<{ label: string; left: string }> = [];
    const cur = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    while (cur.getTime() < end.getTime()) {
      out.push({
        label: cur.toLocaleDateString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }),
        left: left(cur),
      });
      cur.setUTCMonth(cur.getUTCMonth() + 1);
    }
    return out;
  }, [start, end]);

  // Today's marker
  const todayDate = React.useMemo(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }, []);
  const todayInRange = todayDate.getTime() >= start.getTime() && todayDate.getTime() < end.getTime();

  if (countries.length === 0) {
    return (
      <EmptyState
        eyebrow="Nothing to plot"
        body="Add arrival/departure dates to your country legs and the Gantt fills in."
      />
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-bg-raised/30">
      <div className="min-w-[800px]">
        {/* Month ticks */}
        <div className="relative h-7 border-b border-line bg-bg-raised/60">
          {ticks.map((t) => (
            <div
              key={t.label}
              className="absolute top-0 bottom-0 flex items-center px-1 font-mono text-[10px] uppercase tracking-[.14em] text-text-dim"
              style={{ left: t.left, transform: "translateX(0)" }}
            >
              <div className="absolute left-0 top-0 bottom-0 w-px bg-line" />
              <span className="ml-1">{t.label}</span>
            </div>
          ))}
          {todayInRange && (
            <div
              className="absolute top-0 bottom-0 w-px bg-accent-cyan"
              style={{ left: left(todayDate) }}
              title="Today"
            />
          )}
        </div>

        <div className="relative">
          {/* Today line continues across all rows */}
          {todayInRange && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-px bg-accent-cyan/60 z-10"
              style={{ left: left(todayDate) }}
            />
          )}

          {countries.map((country) => {
            const subs = stays
              .filter((s) => s.parentId === country.id)
              .sort((a, b) => a.start.getTime() - b.start.getTime());
            const transitsForLeg = transits.filter(
              (t) => t.toId === country.id || t.fromId === country.id || subs.some((s) => s.id === t.toId || s.id === t.fromId)
            );

            return (
              <div key={country.id} className="border-b border-line/50">
                {/* Country row */}
                <TimelineRow
                  label={country.title}
                  bold
                  bar={{
                    left: left(country.start),
                    width: width(country.start, country.end),
                    color: STATUS_COLOR[country.status as LocationStatus],
                    onClick: () => onSelectLocation?.(country.id),
                    title: `${country.title} — ${formatRange(country.start, country.end)}`,
                  }}
                />
                {/* Sub-city rows */}
                {subs.map((s) => (
                  <TimelineRow
                    key={s.id}
                    label={s.title}
                    inset
                    bar={{
                      left: left(s.start),
                      width: width(s.start, s.end),
                      color: STATUS_COLOR[s.status as LocationStatus],
                      onClick: () => onSelectLocation?.(s.id),
                      title: `${s.title} — ${formatRange(s.start, s.end)}`,
                    }}
                  />
                ))}
                {/* Transit pips below the country block */}
                {transitsForLeg.length > 0 && (
                  <div className="relative h-5 border-t border-line/30 bg-bg-base/20">
                    {transitsForLeg.map((t) => {
                      const Icon = MODE_ICON[t.mode] || Bus;
                      const color = MODE_COLOR[t.mode as keyof typeof MODE_COLOR] || MODE_FALLBACK;
                      return (
                        <div
                          key={t.id}
                          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                          style={{ left: left(t.date) }}
                          title={`${t.from} → ${t.to} · ${t.mode}${t.cost != null ? ` · $${t.cost}` : ""}${t.durationHrs ? ` · ${t.durationHrs}h` : ""}`}
                        >
                          <div
                            className="flex h-3.5 w-3.5 items-center justify-center rounded-full border border-bg-base"
                            style={{ background: color, boxShadow: `0 0 6px ${color}` }}
                          >
                            <Icon className="h-2 w-2 text-bg-base" />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function TimelineRow({
  label, bar, bold, inset,
}: {
  label: string;
  bar: { left: string; width: string; color: string; onClick?: () => void; title: string };
  bold?: boolean;
  inset?: boolean;
}) {
  return (
    <div className={cn("relative flex items-center border-t border-line/30", inset ? "h-7 pl-6" : "h-9 pl-2")}>
      <span className={cn(
        "absolute left-2 z-10 truncate font-mono text-[10px] uppercase tracking-[.10em] text-text-muted bg-bg-raised/80 backdrop-blur-sm px-1 rounded",
        bold && "text-text font-medium",
        inset && "left-6",
      )}>
        {label}
      </span>
      <button
        type="button"
        onClick={bar.onClick}
        title={bar.title}
        className={cn(
          "absolute top-1/2 -translate-y-1/2 rounded transition-opacity hover:opacity-80",
          inset ? "h-3" : "h-5",
        )}
        style={{
          left: bar.left,
          width: bar.width,
          background: bar.color,
          opacity: bold ? 0.7 : 0.92,
          boxShadow: `0 0 8px ${bar.color}40`,
        }}
      />
    </div>
  );
}

function formatRange(s: Date, e: Date): string {
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const nights = Math.max(0, Math.round((e.getTime() - s.getTime()) / 86_400_000));
  return `${fmt(s)} → ${fmt(e)} · ${nights}n`;
}
