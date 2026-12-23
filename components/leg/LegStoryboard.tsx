"use client";
import * as React from "react";
import { motion, Reorder } from "framer-motion";
import { Plane, Bus, Train, Footprints, Ship, Car, ThumbsUp, GripVertical } from "lucide-react";
import type { LegLocation, LegEdge } from "./LegMap";
import { MODE_COLOR, MODE_FALLBACK } from "@/lib/types";
import { cn, formatDateRange, parseModes } from "@/lib/utils";

const MODE_ICON: Record<string, React.ElementType> = {
  flight: Plane,
  bus: Bus,
  train: Train,
  hitchhike: ThumbsUp,
  ferry: Ship,
  drive: Car,
  walk: Footprints,
};

interface StoryStop {
  id: string;
  name: string;
  arrival: string | null;
  departure: string | null;
  nights: number;
  status: string;
  isCountry: boolean;
}

interface StorySegment {
  edge: LegEdge | null;
  fromId: string;
  toId: string;
  mode: string;
  durationHrs: number | null;
  costUsd: number | null;
  /** First flight/service number on the preferred option, if recorded. */
  code: string | null;
  /** Scheduled departure of the first segment — the number he checks for. */
  departTime: string | null;
}

function nights(a: string | null, b: string | null): number {
  if (!a || !b) return 0;
  const ms = new Date(b).getTime() - new Date(a).getTime();
  return Math.max(0, Math.round(ms / 86_400_000));
}

export function LegStoryboard({
  leg, cities, edges, activeId, onJump, onReorder, onSelectEdge,
}: {
  leg: LegLocation;
  /** Ordered child cities of the leg (named `cities`, not `children`, so it
      never collides with the React children prop). */
  cities: LegLocation[];
  edges: LegEdge[];
  activeId: string | null;
  onJump: (id: string) => void;
  /** Called with the new ordered list of city ids after a drag. */
  onReorder: (cityIds: string[]) => void;
  /** Clicking a transit chip opens that edge's detail panel. */
  onSelectEdge?: (edgeId: string) => void;
}) {
  // Local copy of city order for optimistic drag rendering.
  const [order, setOrder] = React.useState<LegLocation[]>(cities);
  React.useEffect(() => { setOrder(cities); }, [cities]);

  const totalNights = React.useMemo(
    () => nights(leg.arrivalDate, leg.departureDate)
      || order.reduce((acc, c) => acc + nights(c.arrivalDate, c.departureDate), 0),
    [leg, order],
  );

  // Build segments along the current ordered list (leg first, then ordered cities).
  const stops: StoryStop[] = React.useMemo(() => [
    { id: leg.id, name: leg.name, arrival: leg.arrivalDate, departure: leg.departureDate, nights: nights(leg.arrivalDate, leg.departureDate), status: leg.status, isCountry: true },
    ...order.map((c) => ({ id: c.id, name: c.name, arrival: c.arrivalDate, departure: c.departureDate, nights: nights(c.arrivalDate, c.departureDate), status: c.status, isCountry: false })),
  ], [leg, order]);

  const segments: StorySegment[] = React.useMemo(() => {
    const out: StorySegment[] = [];
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1], b = stops[i];
      const edge = edges.find(
        (e) =>
          (e.fromLocationId === a.id && e.toLocationId === b.id) ||
          (e.toLocationId === a.id && e.fromLocationId === b.id),
      );
      let mode = "bus";
      let durationHrs: number | null = null;
      let costUsd: number | null = null;
      let code: string | null = null;
      let departTime: string | null = null;
      if (edge) {
        const modes = parseModes(edge.modes);
        const preferred = edge.preferredMode
          ? modes.find((m) => m.mode === edge.preferredMode)
          : modes[0];
        if (preferred) {
          mode = preferred.mode;
          durationHrs = preferred.durationHrs ?? null;
          costUsd = preferred.costUsd ?? null;
          const first = preferred.segments?.[0];
          code = first?.flightNumber ?? null;
          departTime = first?.departTime ?? null;
        }
      }
      out.push({ edge: edge || null, fromId: a.id, toId: b.id, mode, durationHrs, costUsd, code, departTime });
    }
    return out;
  }, [stops, edges]);

  const totalTransit = segments.reduce((acc, s) => acc + (s.costUsd || 0), 0);

  const handleReorder = (newOrder: LegLocation[]) => {
    setOrder(newOrder);
    onReorder(newOrder.map((c) => c.id));
  };

  return (
    <div className="px-4 py-2 md:px-6">
      <div className="mb-1 flex items-baseline justify-between">
        <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">
          storyboard · {order.length} {order.length === 1 ? "city" : "cities"}
          {totalNights > 0 && <span className="ml-2">{totalNights} nights</span>}
          {order.length > 0 && <span className="ml-2 text-text-dim">· drag to reorder</span>}
        </p>
        {totalTransit > 0 && (
          <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">
            transit ${Math.round(totalTransit).toLocaleString()}
          </p>
        )}
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {/* Country chip is always first and not draggable. */}
        <StopChip
          stop={stops[0]}
          active={activeId === leg.id}
          onJump={() => onJump(leg.id)}
          widthBoost={stops[0].nights}
          draggable={false}
        />

        {/* Edge from country → first city */}
        {segments[0] && (
          <SegmentChip
            seg={segments[0]}
            onOpen={segments[0].edge && onSelectEdge ? () => onSelectEdge(segments[0].edge!.id) : undefined}
          />
        )}

        {/* Reorderable city chips */}
        <Reorder.Group
          axis="x"
          values={order}
          onReorder={handleReorder}
          className="flex shrink-0 items-center gap-2"
        >
          {order.map((c, i) => {
            const stop = stops[i + 1];
            const segAfter = segments[i + 1]; // segment from this city to the next
            return (
              <React.Fragment key={c.id}>
                <Reorder.Item value={c} className="shrink-0 list-none">
                  <StopChip
                    stop={stop}
                    active={activeId === c.id}
                    onJump={() => onJump(c.id)}
                    widthBoost={stop.nights}
                    draggable
                  />
                </Reorder.Item>
                {segAfter && (
                  <SegmentChip
                    seg={segAfter}
                    onOpen={segAfter.edge && onSelectEdge ? () => onSelectEdge(segAfter.edge!.id) : undefined}
                  />
                )}
              </React.Fragment>
            );
          })}
        </Reorder.Group>
      </div>
    </div>
  );
}

function StopChip({
  stop, active, onJump, widthBoost, draggable,
}: {
  stop: StoryStop;
  active: boolean;
  onJump: () => void;
  widthBoost: number;
  draggable: boolean;
}) {
  const minW = stop.isCountry ? 110 : 96;
  const w = Math.min(220, minW + widthBoost * 4);
  return (
    <motion.div
      layout
      style={{ width: w }}
      className={cn(
        "shrink-0 rounded-md border px-2 py-1.5 text-left transition-colors",
        active
          ? "border-accent-cyan bg-accent-cyan/10 text-text"
          : "border-line bg-bg-raised/50 text-text-muted hover:border-line-strong hover:text-text",
        draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
      )}
      onClick={onJump}
    >
      <div className="flex items-start justify-between gap-1">
        <p className={cn(
          "font-mono text-[10px] uppercase tracking-[.08em]",
          active ? "text-accent-cyan" : "text-text-dim",
        )}>
          {stop.isCountry ? "country" : "city"}{stop.nights > 0 ? ` · ${stop.nights}n` : ""}
        </p>
        {draggable && <GripVertical className="h-3 w-3 text-text-dim" />}
      </div>
      <p className="truncate text-xs font-medium">{stop.name}</p>
      <p className="truncate font-mono text-[10px] text-text-dim">
        {formatDateRange(stop.arrival, stop.departure)}
      </p>
    </motion.div>
  );
}

function SegmentChip({ seg, onOpen }: { seg: StorySegment; onOpen?: () => void }) {
  const Icon = MODE_ICON[seg.mode] || Bus;
  const color = MODE_COLOR[seg.mode as keyof typeof MODE_COLOR] || MODE_FALLBACK;
  const clickable = !!(seg.edge && onOpen);
  return (
    <button
      type="button"
      disabled={!clickable}
      onClick={onOpen}
      title={clickable ? "Transit details — flight number, times, booking ref" : "No transit recorded yet"}
      className={cn(
        "flex shrink-0 flex-col items-center justify-center rounded px-1 py-0.5 transition-colors",
        clickable ? "cursor-pointer hover:bg-line/60" : "cursor-default",
      )}
    >
      <Icon className="h-3.5 w-3.5" style={{ color }} />
      <div className="mt-0.5 flex flex-col items-center font-mono text-[10px] leading-tight text-text-dim">
        {seg.code && <span className="text-text-muted">{seg.code}</span>}
        {seg.departTime && <span className="text-text-dim">{seg.departTime}</span>}
        {seg.durationHrs != null && <span>{seg.durationHrs}h</span>}
        {seg.costUsd != null && <span>${Math.round(seg.costUsd)}</span>}
        {!seg.edge && <span className="text-accent-amber">?</span>}
      </div>
    </button>
  );
}
