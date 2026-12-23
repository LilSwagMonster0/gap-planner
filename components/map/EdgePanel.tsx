"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { RadarLoader } from "@/components/ui/loader";
import { X, Plane, RefreshCw } from "lucide-react";
import { EdgeStatus, type FlightCheck } from "@/lib/types";
import { cn, formatUsd, parseModes, safeJSON } from "@/lib/utils";
import { TransitModes } from "@/components/map/TransitModes";
import { panelSlide } from "@/lib/motion";
import { toast } from "sonner";
import { motion } from "framer-motion";

interface EdgeDetail {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  modes: string;
  preferredMode: string | null;
  bookingStatus: string;
  bookedCostUsd: number | null;
  flightHistory: string | null;
}

interface Loc {
  id: string;
  name: string;
  lat: number;
  lng: number;
  arrivalDate: string | null;
  departureDate: string | null;
}

// NOTE: exit animation requires the PARENT (map/page.tsx) to own
// <AnimatePresence> around the conditional render with a stable key.
export function EdgePanel({
  id, onClose, locations, className,
}: {
  id: string;
  onClose: () => void;
  locations: Loc[];
  /** Host-specific overrides — the leg deep-dive needs a higher stack order
      than its floating map controls (z-30). */
  className?: string;
}) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<EdgeDetail>({
    queryKey: ["edge", id],
    queryFn: async () => {
      const r = await fetch(`/api/edges/${id}`);
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  // Optimistic: booking-status clicks reflect instantly here and in the
  // ["trip"] cache (map tooltips/panels), rollback on error.
  const patch = useMutation({
    mutationFn: async (body: Partial<EdgeDetail>) => {
      const r = await fetch(`/api/edges/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: ["edge", id] });
      const prevEdge = qc.getQueryData<EdgeDetail>(["edge", id]);
      const prevTrip = qc.getQueryData<unknown>(["trip"]);
      qc.setQueryData<EdgeDetail>(["edge", id], (d) => (d ? { ...d, ...body } : d));
      qc.setQueryData<any>(["trip"], (t: any) =>
        t?.edges
          ? { ...t, edges: t.edges.map((e: any) => (e.id === id ? { ...e, ...body } : e)) }
          : t,
      );
      return { prevEdge, prevTrip };
    },
    onError: (e: any, _body, ctx) => {
      if (ctx?.prevEdge) qc.setQueryData(["edge", id], ctx.prevEdge);
      if (ctx?.prevTrip !== undefined) qc.setQueryData(["trip"], ctx.prevTrip);
      toast.error(`Save failed: ${e.message}`);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["edge", id] });
      qc.invalidateQueries({ queryKey: ["trip"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
    },
  });

  const fromLoc = data && locations.find((l) => l.id === data.fromLocationId);
  const toLoc = data && locations.find((l) => l.id === data.toLocationId);
  const modes = data ? parseModes(data.modes) : [];
  const flightHistory = data ? safeJSON<FlightCheck[]>(data.flightHistory, []) : [];

  const [checking, setChecking] = React.useState(false);
  const checkFlights = async () => {
    if (!fromLoc || !toLoc) return;
    setChecking(true);
    try {
      const dateRange = `${fromLoc.departureDate?.slice(0, 10) || "TBD"} to ${toLoc.arrivalDate?.slice(0, 10) || "TBD"}`;
      const r = await fetch("/api/flights/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          edgeId: id,
          origin: fromLoc.name,
          destination: toLoc.name,
          dateRange,
          originLat: fromLoc.lat, originLng: fromLoc.lng,
          destLat: toLoc.lat, destLng: toLoc.lng,
        }),
      });
      if (!r.ok) throw new Error(await r.text());
      const out = await r.json();
      toast.success(`Cheapest: ${formatUsd(out.cheapest_usd)}`);
      await qc.invalidateQueries({ queryKey: ["edge", id] });
    } catch (e: any) {
      toast.error(`Flight check failed: ${e.message}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <motion.aside
      variants={panelSlide}
      initial="hidden"
      animate="visible"
      exit="exit"
      className={cn(
        "absolute right-0 top-0 z-20 flex h-full w-full max-w-[480px] flex-col border-l border-line bg-bg-base/95 backdrop-blur-md",
        className,
      )}
    >
      <div className="flex items-start justify-between border-b border-line px-4 py-3">
        <div>
          <div className="text-label text-text-dim">Transit</div>
          <div className="mt-0.5 text-base text-text">
            {fromLoc?.name || "?"} → {toLoc?.name || "?"}
          </div>
        </div>
        <button onClick={onClose} className="rounded-md p-1 text-text-muted hover:bg-line hover:text-text">
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {isLoading ? (
          <div className="relative min-h-[160px]">
            <RadarLoader size="sm" label="Loading transit…" className="absolute inset-0" />
          </div>
        ) : (
          <>
            <div>
              <div className="text-label mb-1 text-text-dim">Itinerary</div>
              <TransitModes modes={modes} preferredMode={data?.preferredMode} />
            </div>

            <div>
              <div className="text-label mb-1 text-text-dim">Booking status</div>
              <div className="flex flex-wrap gap-1">
                {EdgeStatus.map((s) => (
                  <Button
                    key={s}
                    size="sm"
                    variant={data?.bookingStatus === s ? (s === "BOOKED" ? "booked" : "default") : "outline"}
                    onClick={() => patch.mutate({ bookingStatus: s })}
                  >
                    {s}
                  </Button>
                ))}
              </div>
              {data?.bookingStatus === "BOOKED" && data?.bookedCostUsd != null && (
                <div className="mt-2 text-xs text-text-muted">
                  Paid <span className="text-accent-green">{formatUsd(data.bookedCostUsd)}</span>
                </div>
              )}
            </div>

            <Separator />

            <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="text-label text-text-dim">Flight check</div>
                <Button size="sm" variant="outline" onClick={checkFlights} disabled={checking}>
                  {checking ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Plane className="h-3 w-3" />}
                  Check now
                </Button>
              </div>
              {flightHistory.length === 0 ? (
                <p className="text-xs text-text-dim">No checks yet. Click Check to run Sky.</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {flightHistory.slice(-5).reverse().map((c, i) => (
                    <li key={i} className="flex justify-between rounded-md border border-line bg-bg-raised/30 px-2 py-1">
                      <span className="text-text-muted">{new Date(c.checkedAt).toLocaleString()}</span>
                      <a className="text-accent-cyan hover:underline" href={c.providerLink} target="_blank" rel="noreferrer">
                        {formatUsd(c.lowestPriceUsd)}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </motion.aside>
  );
}
