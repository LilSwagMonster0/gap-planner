"use client";
import * as React from "react";
import dynamic from "next/dynamic";
import { AnimatePresence } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { AddLocationSearch } from "@/components/map/AddLocationSearch";
import { LocationPanel } from "@/components/map/LocationPanel";
import { EdgePanel } from "@/components/map/EdgePanel";
import { usePlanner } from "@/lib/store";
import { RadarLoader } from "@/components/ui/loader";
import { AlertCircle, RefreshCw } from "lucide-react";

// MapLibre is browser-only — disable SSR.
const WorldMap = dynamic(() => import("@/components/map/WorldMap").then((m) => m.WorldMap), { ssr: false });

interface TripData {
  trip: { id: string; name: string; startDate: string; endDate: string };
  locations: Array<{
    id: string; name: string; parentId: string | null; lat: number; lng: number;
    status: string; arrivalDate: string | null; departureDate: string | null;
    countryCode: string;
  }>;
  edges: Array<{
    id: string; fromLocationId: string; toLocationId: string;
    modes: string; preferredMode: string | null; bookingStatus: string;
  }>;
}

export default function MapPage() {
  const selectedLocation = usePlanner((s) => s.selectedLocationId);
  const selectedEdge = usePlanner((s) => s.selectedEdgeId);
  const closePanel = usePlanner((s) => s.closePanel);

  const { data, isLoading, error, refetch } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  return (
    <div className="relative h-full w-full overflow-hidden">
      {/* Top bar — status-count badges removed (chrome noise per UX review;
          dot colors on the map already convey status). */}
      <div className="absolute left-0 right-0 top-0 z-10 flex items-center gap-3 px-4 py-3 md:px-6">
        <div className="flex-1 max-w-md">
          <AddLocationSearch />
        </div>
      </div>

      {/* Map */}
      {error ? (
        <div className="absolute inset-0 flex items-center justify-center bg-bg-base/95">
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-md border border-accent-red/30 bg-accent-red/5 px-6 py-5 text-center">
            <AlertCircle className="h-6 w-6 text-accent-red" />
            <div className="font-mono text-[11px] uppercase tracking-[.18em] text-accent-red">FAILED TO LOAD PLAN</div>
            <div className="font-mono text-[11px] text-text-muted break-words">{String((error as Error).message).slice(0, 240)}</div>
            <button
              type="button"
              onClick={() => refetch()}
              className="mt-1 flex items-center gap-1.5 rounded-md border border-line-strong bg-line-strong px-3 py-1.5 font-mono text-[10px] tracking-[.14em] text-text hover:bg-bg-raised"
            >
              <RefreshCw className="h-3 w-3" /> RETRY
            </button>
          </div>
        </div>
      ) : isLoading ? (
        <RadarLoader overlay label="Loading plan…" />
      ) : data ? (
        <>
          <WorldMap locations={data.locations} edges={data.edges} />
          <AnimatePresence mode="wait">
            {selectedLocation ? (
              <LocationPanel key={selectedLocation} id={selectedLocation} onClose={closePanel} />
            ) : selectedEdge ? (
              <EdgePanel key={selectedEdge} id={selectedEdge} onClose={closePanel} locations={data.locations} />
            ) : null}
          </AnimatePresence>
        </>
      ) : null}
    </div>
  );
}
