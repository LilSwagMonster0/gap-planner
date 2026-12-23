"use client";
import * as React from "react";
import {
  Plane, Bus, Train, Ship, Car, Footprints, ThumbsUp,
} from "lucide-react";
import { STATUS_COLOR, MODE_COLOR, MODE_FALLBACK, type LocationStatus } from "@/lib/types";
import { categoryIconFor } from "@/components/tasks/CategoryIcon";
import { cn } from "@/lib/utils";
import { dayKeyOf, eventsByDay, gapDays, type CalEvent } from "@/lib/calendar-events";

/** "rgb(r g b)" → "rgb(r g b / a)" for glows. */
const withAlpha = (rgb: string, a: number) => rgb.replace(")", ` / ${a})`);

/** Diagonal hatch for days outside the mission window. */
const HATCH: React.CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, rgba(180,220,255,0.045) 0 1px, transparent 1px 7px)",
};

const MODE_ICON: Record<string, React.ElementType> = {
  flight: Plane, bus: Bus, train: Train, ferry: Ship, drive: Car, hitchhike: ThumbsUp, walk: Footprints,
};
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Anchor the grid to Monday of the week containing the 1st of the month.
function startOfMonthCell(year: number, month0: number): Date {
  const first = new Date(Date.UTC(year, month0, 1));
  const dow = (first.getUTCDay() + 6) % 7; // Mon=0
  return new Date(Date.UTC(year, month0, 1 - dow));
}

interface WeekStaySegment {
  stay: Extract<CalEvent, { kind: "stay" }>;
  startCol: number; // 0-6 within the week
  endCol: number;   // exclusive (1-7)
  // True if this stay starts here (this is the bar's left edge); used for label placement
  isLeftEdge: boolean;
  isRightEdge: boolean;
}

export function CalendarMonthGrid({
  year, month0, events, filters, onDayClick, onSelectLocation,
}: {
  year: number;
  month0: number;
  events: CalEvent[];
  filters: { stays: boolean; transits: boolean; tasks: boolean; gaps: boolean };
  onDayClick: (date: Date) => void;
  onSelectLocation?: (id: string) => void;
}) {
  const today = React.useMemo(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }, []);
  const todayKey = dayKeyOf(today);

  const monthStart = React.useMemo(() => new Date(Date.UTC(year, month0, 1)), [year, month0]);
  const monthEnd = React.useMemo(() => new Date(Date.UTC(year, month0 + 1, 1)), [year, month0]);
  const gridStart = React.useMemo(() => startOfMonthCell(year, month0), [year, month0]);
  const gapSet = React.useMemo(() => gapDays(events, monthStart, monthEnd), [events, monthStart, monthEnd]);
  const byDay = React.useMemo(() => eventsByDay(events), [events]);

  // Mission window — country-stay extent. Days outside it get the hatch.
  const tripWindow = React.useMemo(() => {
    const stays = events.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay" && e.isCountry);
    if (stays.length === 0) return null;
    return {
      start: Math.min(...stays.map((s) => s.start.getTime())),
      end: Math.max(...stays.map((s) => s.end.getTime())),
    };
  }, [events]);

  // 6 weeks × 7 days = 42 cells.
  const weeks = React.useMemo(() => {
    const out: Date[][] = [];
    let cur = new Date(gridStart);
    for (let w = 0; w < 6; w++) {
      const week: Date[] = [];
      for (let d = 0; d < 7; d++) {
        week.push(new Date(cur));
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      out.push(week);
    }
    return out;
  }, [gridStart]);

  // For each week, project both country-level stays AND sub-city stays into
  // lanes. Country always gets lane 0 (top, prominent). Sub-cities get
  // lanes 1..N, packed by overlap. This is what makes Brazil → Salvador →
  // Recife → Rio readable on the calendar.
  const weekStays = React.useMemo(() => {
    const allStays = events.filter((e): e is Extract<CalEvent, { kind: "stay" }> =>
      e.kind === "stay" && filters.stays
    );
    return weeks.map((week) => {
      const weekStart = week[0];
      const weekEndExclusive = new Date(week[6].getTime() + 86_400_000);
      const segments: WeekStaySegment[] = [];
      for (const s of allStays) {
        const overlapStart = Math.max(s.start.getTime(), weekStart.getTime());
        const overlapEnd = Math.min(s.end.getTime(), weekEndExclusive.getTime());
        if (overlapEnd <= overlapStart) continue;
        const startCol = Math.round((overlapStart - weekStart.getTime()) / 86_400_000);
        const endCol = Math.round((overlapEnd - weekStart.getTime()) / 86_400_000);
        segments.push({
          stay: s,
          startCol,
          endCol,
          isLeftEdge: s.start.getTime() >= weekStart.getTime(),
          isRightEdge: s.end.getTime() <= weekEndExclusive.getTime(),
        });
      }
      // Country = lane 0 (one or more stacked if multiple countries collide).
      const countrySegs = segments.filter((s) => s.stay.isCountry).sort((a, b) => a.startCol - b.startCol);
      const citySegs = segments.filter((s) => !s.stay.isCountry).sort((a, b) => a.startCol - b.startCol);

      const out: Array<WeekStaySegment & { lane: number }> = [];
      const countryLaneEnd: number[] = [];
      for (const seg of countrySegs) {
        let lane = 0;
        while (countryLaneEnd[lane] != null && countryLaneEnd[lane] > seg.startCol) lane++;
        countryLaneEnd[lane] = seg.endCol;
        out.push({ ...seg, lane });
      }
      const countryLanes = Math.max(0, countryLaneEnd.length);
      const cityLaneEnd: number[] = [];
      for (const seg of citySegs) {
        let lane = 0;
        while (cityLaneEnd[lane] != null && cityLaneEnd[lane] > seg.startCol) lane++;
        cityLaneEnd[lane] = seg.endCol;
        out.push({ ...seg, lane: countryLanes + lane });
      }
      return out;
    });
  }, [weeks, events, filters.stays]);

  // Pre-compute transit pips per week so we can render them as inline icons
  // sitting between consecutive sub-city bars.
  const weekTransits = React.useMemo(() => {
    if (!filters.transits) return weeks.map(() => []);
    const allTransits = events.filter((e): e is Extract<CalEvent, { kind: "transit" }> => e.kind === "transit");
    return weeks.map((week) => {
      const weekStart = week[0];
      const weekEndExclusive = new Date(week[6].getTime() + 86_400_000);
      return allTransits
        .filter((t) => t.date.getTime() >= weekStart.getTime() && t.date.getTime() < weekEndExclusive.getTime())
        .map((t) => {
          const col = Math.floor((t.date.getTime() - weekStart.getTime()) / 86_400_000);
          return { transit: t, col };
        });
    });
  }, [weeks, events, filters.transits]);

  return (
    <div className="surface-panel overflow-hidden">
      {/* Weekday header — legible, hairline below */}
      <div className="grid grid-cols-7 border-b border-line bg-bg-raised text-center text-label text-text-muted">
        {WEEKDAYS.map((d) => (
          <div key={d} className="px-2 py-2.5">
            {d}
          </div>
        ))}
      </div>

      {/* Weeks */}
      {weeks.map((week, wIdx) => (
        <div key={wIdx} className="relative grid grid-cols-7 border-b border-line last:border-b-0">
          {week.map((d, dIdx) => {
            const inMonth = d.getUTCMonth() === month0;
            const k = dayKeyOf(d);
            const isToday = k === todayKey;
            const isWeekend = dIdx >= 5;
            const isGap = filters.gaps && inMonth && gapSet.has(k);
            const outsideTrip = !!tripWindow && inMonth &&
              (d.getTime() < tripWindow.start || d.getTime() >= tripWindow.end);
            const dayEvents = (byDay.get(k) ?? []).filter((e) => {
              if (e.kind === "stay") return false; // stays render as bars below
              if (e.kind === "transit" && !filters.transits) return false;
              if (e.kind === "task" && !filters.tasks) return false;
              return true;
            });
            const transits = dayEvents.filter((e): e is Extract<CalEvent, { kind: "transit" }> => e.kind === "transit");
            const tasks = dayEvents.filter((e): e is Extract<CalEvent, { kind: "task" }> => e.kind === "task");

            return (
              <DayCell
                key={k}
                date={d}
                inMonth={inMonth}
                isToday={isToday}
                isWeekend={isWeekend}
                isGap={isGap}
                outsideTrip={outsideTrip}
                transits={transits}
                tasks={tasks}
                onClick={() => onDayClick(d)}
              />
            );
          })}

          {/* Stay bars overlaid on top of the row.
              Country bars: tall, full-color, prominent label.
              City bars: shorter, slightly muted, smaller label. */}
          {weekStays[wIdx].map((seg, i) => {
            const color = STATUS_COLOR[seg.stay.status as LocationStatus];
            const widthPct = ((seg.endCol - seg.startCol) / 7) * 100;
            const leftPct = (seg.startCol / 7) * 100;
            const isCountry = seg.stay.isCountry;
            const barHeight = isCountry ? 20 : 14;
            const baseTop = 28; // below the date number row
            const laneSpacing = isCountry ? 22 : 16;
            // Lane indices: country (0..K-1), then cities (K..). We'll
            // use the lane number directly with mixed spacing.
            const top = baseTop + seg.lane * laneSpacing;
            return (
              <button
                key={`${seg.stay.id}-${i}`}
                type="button"
                onClick={(e) => { e.stopPropagation(); onSelectLocation?.(seg.stay.id); }}
                title={`${seg.stay.title} · ${seg.stay.status}`}
                className={cn(
                  "absolute z-10 flex items-center px-2 shadow-sm transition-transform hover:scale-y-110 hover:shadow-md",
                  seg.isLeftEdge ? "rounded-l-md" : "",
                  seg.isRightEdge ? "rounded-r-md" : "",
                  isCountry
                    ? "text-[10px] font-medium uppercase tracking-[.10em] text-bg-base"
                    : "text-[10px] font-medium uppercase tracking-[.08em] text-bg-base",
                )}
                style={{
                  left: `calc(${leftPct}% + 3px)`,
                  width: `calc(${widthPct}% - 6px)`,
                  top: `${top}px`,
                  height: `${barHeight}px`,
                  background: color,
                  opacity: isCountry ? 0.95 : 0.85,
                  // Sub-cities get an inset border to differentiate when
                  // they sit visually right under the country band.
                  ...(isCountry ? {} : { boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.25)" }),
                }}
              >
                {seg.isLeftEdge && (
                  <span className="truncate">{seg.stay.title}</span>
                )}
              </button>
            );
          })}

          {/* Transit pips between bars: small mode-icon overlays positioned
              on the day they happen, sitting just under the city lane stack
              so they read as the connector. */}
          {weekTransits[wIdx].map(({ transit, col }) => {
            const Icon = MODE_ICON[transit.mode] || Bus;
            const color = MODE_COLOR[transit.mode as keyof typeof MODE_COLOR] || MODE_FALLBACK;
            const leftPct = (col / 7) * 100 + (1 / 7) * 50; // center of cell
            // Place under the city lane stack — leave room for up to 4 city lanes.
            const lanesEstimate = Math.max(
              1,
              ...weekStays[wIdx].filter((s) => !s.stay.isCountry).map((s) => s.lane + 1),
            );
            const top = 28 + 22 + (lanesEstimate - 1) * 16 + 4;
            return (
              <span
                key={transit.id}
                className="pointer-events-none absolute z-20 -translate-x-1/2 rounded-full border border-bg-base"
                style={{
                  left: `${leftPct}%`,
                  top: `${top}px`,
                  width: "16px",
                  height: "16px",
                  background: color,
                  boxShadow: `0 0 8px ${withAlpha(color, 0.5)}`,
                }}
                title={`${transit.from} → ${transit.to} · ${transit.mode}${transit.cost != null ? ` · $${transit.cost}` : ""}${transit.durationHrs ? ` · ${transit.durationHrs}h` : ""}`}
              >
                <Icon className="h-2.5 w-2.5 text-bg-base m-auto mt-[1.5px]" />
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function DayCell({
  date, inMonth, isToday, isWeekend, isGap, outsideTrip, transits, tasks, onClick,
}: {
  date: Date;
  inMonth: boolean;
  isToday: boolean;
  isWeekend: boolean;
  isGap: boolean;
  outsideTrip: boolean;
  transits: Array<Extract<CalEvent, { kind: "transit" }>>;
  tasks: Array<Extract<CalEvent, { kind: "task" }>>;
  onClick: () => void;
}) {
  const dayNum = date.getUTCDate();

  return (
    <button
      type="button"
      onClick={onClick}
      style={outsideTrip ? HATCH : undefined}
      title={outsideTrip ? "Outside the trip window" : undefined}
      className={cn(
        "group relative min-h-[150px] border-r border-line px-1.5 pb-1 pt-1.5 text-left transition-colors duration-fast ease-out last:border-r-0",
        !inMonth && "bg-bg-base opacity-40",
        inMonth && isWeekend && !outsideTrip && "bg-bg-raised",
        inMonth && "hover:bg-bg-hover",
        isGap && inMonth && "bg-accent-amber/5",
      )}
    >
      {/* Day number — promoted to dominant element */}
      <div className="flex items-baseline justify-between">
        <span
          className={cn(
            "font-mono tabular-nums",
            isToday
              ? "rounded-md bg-accent-cyan px-1.5 py-0.5 text-[12px] font-medium text-bg-base shadow-glow-cyan"
              : inMonth
                ? "px-0.5 text-[13px] font-medium text-text"
                : "px-0.5 text-[12px] text-text-dim",
          )}
        >
          {dayNum}
        </span>
      </div>

      {/* Spacer for the stay-bar overlay zone (country + up to ~4 city lanes
          + a transit pip row). Stays render absolutely-positioned from the
          parent week container; this reserves vertical room so content
          below doesn't collide with them. */}
      <div className="h-[100px]" aria-hidden />

      {/* Transits — single small dot per transit, mode-colored */}
      {transits.length > 0 && (
        <div className="flex items-center gap-1">
          {transits.slice(0, 4).map((t) => {
            const Icon = MODE_ICON[t.mode] || Bus;
            const color = MODE_COLOR[t.mode as keyof typeof MODE_COLOR] || MODE_FALLBACK;
            return (
              <span
                key={t.id}
                title={`${t.from} → ${t.to} · ${t.mode}${t.cost != null ? ` · $${t.cost}` : ""}${t.durationHrs ? ` · ${t.durationHrs}h` : ""}`}
                className="inline-flex h-4 w-4 items-center justify-center rounded-full"
                style={{ background: withAlpha(color, 0.18) }}
              >
                <Icon className="h-2.5 w-2.5" style={{ color }} />
              </span>
            );
          })}
          {transits.length > 4 && (
            <span className="text-micro text-text-dim">+{transits.length - 4}</span>
          )}
        </div>
      )}

      {/* Tasks — grouped pill if more than 1 */}
      {tasks.length > 0 && (
        <div className="mt-1 flex items-center gap-1">
          {tasks.length === 1 ? (
            <TaskPill title={tasks[0].title} category={tasks[0].category} />
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-line bg-bg-raised px-1 py-0.5 text-micro uppercase text-text-muted"
              title={tasks.map((t) => t.title).join(" · ")}
            >
              <span className="tabular-nums">{tasks.length}</span>
              <span>tasks</span>
            </span>
          )}
        </div>
      )}
    </button>
  );
}

/** A single dated task inside a day cell — lucide glyph + truncated title. */
function TaskPill({ title, category }: { title: string; category: string }) {
  const Icon = categoryIconFor(category);
  return (
    <span
      className="inline-flex items-center gap-1 rounded-sm border border-line bg-bg-raised px-1 py-0.5 text-micro uppercase text-text-muted"
      title={title}
    >
      <Icon className="h-3 w-3 shrink-0 text-text-dim" aria-hidden />
      <span className="max-w-[64px] truncate normal-case">{title}</span>
    </span>
  );
}
