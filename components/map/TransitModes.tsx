"use client";
import * as React from "react";
import { Plane, Bus, Train, Footprints, Ship, Car, ThumbsUp, Copy, Check } from "lucide-react";
import { MODE_COLOR, MODE_FALLBACK, type TransitOption } from "@/lib/types";
import { formatUsd } from "@/lib/utils";

const MODE_ICON: Record<string, React.ElementType> = {
  flight: Plane,
  bus: Bus,
  train: Train,
  hitchhike: ThumbsUp,
  ferry: Ship,
  drive: Car,
  walk: Footprints,
};

/** Copyable reference chip — booking refs get typed into check-in forms, so
 *  one click beats selecting six characters of monospace on a phone. */
function RefChip({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(value).then(
          () => { setCopied(true); setTimeout(() => setCopied(false), 1200); },
          () => {},
        );
      }}
      className="group flex items-center gap-1 rounded border border-line bg-bg-base/60 px-1.5 py-0.5 font-mono text-[10px] text-text-muted hover:border-line-strong hover:text-text"
      title={`Copy ${label}`}
    >
      <span className="uppercase tracking-[.12em] text-text-dim">{label}</span>
      <span className="text-text">{value}</span>
      {copied
        ? <Check className="h-2.5 w-2.5 text-accent-green" />
        : <Copy className="h-2.5 w-2.5 opacity-0 group-hover:opacity-100" />}
    </button>
  );
}

/** One physical hop: flight number, operator, and the endpoints with times. */
function SegmentRow({ seg, color }: { seg: NonNullable<TransitOption["segments"]>[number]; color: string }) {
  const code = [seg.carrier, seg.flightNumber].filter(Boolean).join(" ");
  const from = seg.fromCode || seg.fromName;
  const to = seg.toCode || seg.toName;
  return (
    <div className="flex gap-2 border-l-2 pl-2" style={{ borderColor: color }}>
      <div className="min-w-0 flex-1">
        {code && <div className="font-mono text-xs text-text">{code}</div>}
        <div className="flex flex-wrap items-baseline gap-x-1.5 font-mono text-[11px] text-text-muted">
          {from && <span className="text-text">{from}</span>}
          {seg.departTime && <span className="text-accent-cyan">{seg.departTime}</span>}
          {(from || to) && <span className="text-text-dim">→</span>}
          {to && <span className="text-text">{to}</span>}
          {seg.arriveTime && <span className="text-accent-cyan">{seg.arriveTime}</span>}
          {seg.durationHrs != null && <span className="text-text-dim">{seg.durationHrs}h</span>}
        </div>
        {(seg.fromName || seg.toName) && (from !== seg.fromName || to !== seg.toName) && (
          <div className="truncate text-[10px] text-text-dim">
            {[seg.fromName, seg.toName].filter(Boolean).join(" → ")}
          </div>
        )}
        {seg.notes && <p className="mt-0.5 text-[10px] leading-relaxed text-text-dim">{seg.notes}</p>}
      </div>
    </div>
  );
}

/** Full detail for an edge's transit options — the thing you want when you
 *  click a line on the map: flight numbers, departure times, refs, cost.
 *  Shared by the world-map EdgePanel and the leg deep-dive. */
export function TransitModes({
  modes,
  preferredMode,
}: {
  modes: TransitOption[];
  preferredMode?: string | null;
}) {
  if (modes.length === 0) {
    return <p className="text-xs text-text-dim">No transit options recorded yet.</p>;
  }
  return (
    <div className="space-y-1.5">
      {modes.map((m, i) => {
        const color = MODE_COLOR[m.mode] ?? MODE_FALLBACK;
        const Icon = MODE_ICON[m.mode] || Bus;
        const isPreferred = preferredMode ? m.mode === preferredMode : modes.length === 1;
        return (
          <div
            key={i}
            className="rounded-md border bg-bg-raised/50 px-3 py-2"
            style={{ borderColor: isPreferred ? color : undefined }}
          >
            <div className="flex items-center gap-2">
              <Icon className="h-3.5 w-3.5 shrink-0" style={{ color }} />
              <div className="flex-1 text-sm capitalize text-text">{m.mode}</div>
              <div className="text-xs text-text-muted">
                {m.durationHrs != null && <span>{m.durationHrs}h </span>}
                {m.costUsd != null && <span className="text-accent-cyan">{formatUsd(m.costUsd)}</span>}
              </div>
            </div>

            {m.segments && m.segments.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {m.segments.map((s, si) => <SegmentRow key={si} seg={s} color={color} />)}
              </div>
            )}

            {(m.confirmation || m.ticketNumber || m.bookedVia) && (
              <div className="mt-2 flex flex-wrap items-center gap-1">
                {m.confirmation && <RefChip label="ref" value={m.confirmation} />}
                {m.ticketNumber && <RefChip label="ticket" value={m.ticketNumber} />}
                {m.bookedVia && (
                  <span className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-text-dim">
                    via {m.bookedVia}
                  </span>
                )}
              </div>
            )}

            {m.notes && (
              <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-text-muted">{m.notes}</p>
            )}
            {m.providerLink && (
              <a
                className="mt-1 inline-block text-xs text-accent-cyan hover:underline"
                href={m.providerLink}
                target="_blank"
                rel="noreferrer"
              >
                View flight →
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
}
