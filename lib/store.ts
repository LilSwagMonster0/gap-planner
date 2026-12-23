// Tiny shared client-side state for cross-tab interactions.
// (Most data lives in TanStack Query / Prisma; this only holds UI state.)
import { create } from "zustand";

// World view = top-level country pins only.
// Country view = zoomed into one country: shows its sub-cities + within-country
// edges + faded entry/exit edges from neighboring countries.
export type MapView = { kind: "world" } | { kind: "country"; locationId: string };

interface PlannerStore {
  selectedLocationId: string | null;
  selectedEdgeId: string | null;
  selectLocation: (id: string | null) => void;
  selectEdge: (id: string | null) => void;
  closePanel: () => void;
  // Cross-tab: when a task gets clicked we may want to highlight a pin.
  highlightLocationId: string | null;
  setHighlight: (id: string | null) => void;
  // Map view scoping.
  mapView: MapView;
  enterCountry: (locationId: string) => void;
  exitCountry: () => void;
}

export const usePlanner = create<PlannerStore>((set) => ({
  selectedLocationId: null,
  selectedEdgeId: null,
  highlightLocationId: null,
  mapView: { kind: "world" },
  selectLocation: (id) => set({ selectedLocationId: id, selectedEdgeId: null }),
  selectEdge: (id) => set({ selectedEdgeId: id, selectedLocationId: null }),
  closePanel: () => set({ selectedLocationId: null, selectedEdgeId: null }),
  setHighlight: (id) => set({ highlightLocationId: id }),
  enterCountry: (locationId) => set({ mapView: { kind: "country", locationId } }),
  exitCountry: () => set({ mapView: { kind: "world" } }),
}));
