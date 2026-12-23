"use client";
import * as React from "react";
import MapGL, { Marker, Source, Layer, NavigationControl, useMap } from "react-map-gl/maplibre";
import { ArrowLeft, Compass } from "lucide-react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { STATUS_COLOR, MODE_COLOR, MODE_FALLBACK, ACCENT, type LocationStatus, type TransitOption } from "@/lib/types";
import { usePlanner } from "@/lib/store";
import { safeJSON, isStretchStop, parseModes } from "@/lib/utils";
import {
  greatCircle, flightArc, bboxOf, haversineKm,
  DEEP_DIVE_PADDING, DEEP_DIVE_BBOX_PAD, DEEP_DIVE_MAX_ZOOM,
} from "@/lib/geo";
import { getMapStyle } from "@/lib/map-styles";
import { cameraDuration, prefersReducedMotion, usePrefersReducedMotion, SPRING_UI, TWEEN_MED } from "@/lib/motion";
import { Button } from "@/components/ui/button";

interface Location {
  id: string;
  name: string;
  parentId: string | null;
  lat: number;
  lng: number;
  status: string;
  arrivalDate: string | null;
  departureDate: string | null;
  countryCode: string;
}
interface Edge {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  modes: string;
  preferredMode: string | null;
  bookingStatus: string;
}

/** Modes drawn as lifted arcs; ground modes follow the plain great circle. */
const ARC_MODES = new Set(["flight", "ferry"]);

// Dash sequence for the "comet flow" overlay — cycling these through
// setPaintProperty every ~80ms slides the dashes from origin → destination
// (the classic MapLibre dash-flow technique; reads as direction of travel).
const DASH_STEPS: number[][] = [
  [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5], [3, 4, 0],
  [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
];

/* Shared paint expression fragments (typed loosely — maplibre's expression
   tuple types reject deep literals under strict TS). */
const DIM: any = ["coalesce", ["feature-state", "dim"], 0];
const HOVER_OR_SEL: any = [
  "any",
  ["boolean", ["feature-state", "hover"], false],
  ["boolean", ["feature-state", "selected"], false],
];
/* Booking status is the story at world zoom: BOOKED hops are wide + solid,
   everything else is visibly a plan — long-dashed, slightly lighter. */
const IS_BOOKED: any = ["==", ["get", "status"], "BOOKED"];
const STATUS_W: any = ["case", IS_BOOKED, 1.4, 1];
// Data-only multiplier (hover/selection × booking status). MUST NOT contain a
// zoom expression — it gets nested inside the top-level zoom interpolate below,
// and maplibre forbids `zoom` anywhere but as direct input to a top-level
// step/interpolate. So the zoom ramp is the outer expression and this factor
// is baked into each stop's output.
const WIDTH_FACTOR: any = ["*", ["case", HOVER_OR_SEL, 1.5, 1], STATUS_W];
const CORE_WIDTH: any = [
  "interpolate", ["linear"], ["zoom"],
  1, ["*", 1.9, WIDTH_FACTOR],
  5, ["*", 2.6, WIDTH_FACTOR],
  10, ["*", 3.4, WIDTH_FACTOR],
];
const STATUS_DASH: any = [
  "case",
  ["==", ["get", "mode"], "hitchhike"], ["literal", [2, 2]],
  IS_BOOKED, ["literal", [1, 0]],
  ["literal", [6, 2.4]],
];

export function WorldMap({ locations, edges }: { locations: Location[]; edges: Edge[] }) {
  const select = usePlanner((s) => s.selectLocation);
  const selectEdge = usePlanner((s) => s.selectEdge);
  const enterCountry = usePlanner((s) => s.enterCountry);
  const exitCountry = usePlanner((s) => s.exitCountry);
  const mapView = usePlanner((s) => s.mapView);
  const highlightId = usePlanner((s) => s.highlightLocationId);
  const selectedLocationId = usePlanner((s) => s.selectedLocationId);
  const selectedEdgeId = usePlanner((s) => s.selectedEdgeId);
  const reduced = usePrefersReducedMotion();
  const router = useRouter();

  /* ── Auto deep-dive: clicking a country zooms the camera into its frame
        (the SAME frame the /leg page opens on) and then routes there — one
        continuous move, no second button press. ESC cancels mid-flight. ── */
  const [navLeg, setNavLeg] = React.useState<Location | null>(null);
  React.useEffect(() => {
    if (!navLeg) return;
    const ms = cameraDuration(1100);
    const t = setTimeout(() => router.push(`/leg/${navLeg.id}`), ms > 0 ? ms + 320 : 180);
    return () => clearTimeout(t);
  }, [navLeg, router]);

  /* ── Derived collections, all memoized so re-renders (hover, selection,
        refetch) never hand maplibre new source data or refire camera fits. ── */
  const visible = React.useMemo(() => locations.filter((l) => l.status !== "DROPPED"), [locations]);
  const top = React.useMemo(() => visible.filter((l) => !l.parentId), [visible]);
  const subs = React.useMemo(() => visible.filter((l) => l.parentId), [visible]);
  const parentById = React.useMemo(() => new Map(top.map((l) => [l.id, l])), [top]);
  const byId = React.useMemo(() => new Map(visible.map((l) => [l.id, l])), [visible]);

  const focusCountryId = mapView.kind === "country" ? mapView.locationId : null;
  const focusCountry = React.useMemo(
    () => (focusCountryId ? top.find((l) => l.id === focusCountryId) ?? null : null),
    [top, focusCountryId],
  );
  const focusedChildren = React.useMemo(
    () => (focusCountryId ? subs.filter((s) => s.parentId === focusCountryId) : []),
    [subs, focusCountryId],
  );
  const neighborIds = React.useMemo(() => {
    const ids = new Set<string>();
    if (!focusCountryId) return ids;
    for (const e of edges) {
      if (e.fromLocationId === focusCountryId) ids.add(e.toLocationId);
      if (e.toLocationId === focusCountryId) ids.add(e.fromLocationId);
    }
    return ids;
  }, [edges, focusCountryId]);

  // ESC exits country view (and cancels a pending deep-dive navigation).
  React.useEffect(() => {
    if (mapView.kind !== "country") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setNavLeg(null); exitCountry(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mapView.kind, exitCountry]);

  /* ── Next-hop beacon: the first leg you haven't departed yet gets a
        permanent pulse — ties the T-count pill to the map. ── */
  const nextHopId = React.useMemo(() => {
    const now = Date.now();
    let best: { id: string; t: number } | null = null;
    for (const l of top) {
      if (!l.arrivalDate) continue;
      const dep = l.departureDate ? new Date(l.departureDate).getTime() : Infinity;
      if (dep < now) continue; // already left
      const t = new Date(l.arrivalDate).getTime();
      if (!best || t < best.t) best = { id: l.id, t };
    }
    return best?.id ?? null;
  }, [top]);

  /* Sequence badges: focused children numbered in itinerary order. */
  const seqById = React.useMemo(() => {
    const m = new Map<string, number>();
    focusedChildren.forEach((c, i) => m.set(c.id, i + 1));
    return m;
  }, [focusedChildren]);

  /* ── Edge feature collections. Stable across view changes: country-view
        dimming rides on feature-state (tweened in EdgeFx), intra-country
        visibility rides on layer filters — the data itself never rebuilds. ── */
  const interEdges = React.useMemo(
    () => edges.filter((e) => {
      const f = byId.get(e.fromLocationId);
      const t = byId.get(e.toLocationId);
      return !!f && !!t && !f.parentId && !t.parentId;
    }),
    [edges, byId],
  );

  /* In country view, an inter-country edge touching the focused country must
     launch from the itinerary's actual entry/exit CITY, not the country's
     seeded centroid pin (e.g. Brazil→Patagonia leaves from Rio, not from a
     point near Recife). Order indexes can be stale after appended stops, so
     we anchor to the child geographically nearest the far endpoint — which
     is the entry/exit city for any sane routing. World view keeps centroid
     anchors so lines meet the country pins. */
  const anchorForCountry = React.useCallback(
    (loc: Location, far: Location): Location => {
      if (loc.id !== focusCountryId) return loc;
      let best: Location | null = null;
      let bestD = Infinity;
      for (const s of subs) {
        if (s.parentId !== loc.id) continue;
        const d = (s.lat - far.lat) ** 2 + (s.lng - far.lng) ** 2;
        if (d < bestD) { bestD = d; best = s; }
      }
      return best ?? loc;
    },
    [focusCountryId, subs],
  );

  const interEdgeFC = React.useMemo(() => {
    const features = interEdges.map((e) => {
      const f0 = byId.get(e.fromLocationId)!;
      const t0 = byId.get(e.toLocationId)!;
      const f = anchorForCountry(f0, t0);
      const t = anchorForCountry(t0, f0);
      const modes = parseModes(e.modes);
      const primaryMode = (e.preferredMode || modes[0]?.mode || "flight") as keyof typeof MODE_COLOR;
      const preferred = (e.preferredMode ? modes.find((m) => m.mode === e.preferredMode) : modes[0]) ?? null;
      return {
        type: "Feature" as const,
        properties: {
          id: e.id,
          color: MODE_COLOR[primaryMode] ?? MODE_FALLBACK,
          mode: primaryMode,
          status: e.bookingStatus,
          fromId: e.fromLocationId,
          toId: e.toLocationId,
          durationHrs: preferred?.durationHrs ?? null,
          costUsd: preferred?.costUsd ?? null,
        },
        geometry: {
          type: "LineString" as const,
          coordinates: ARC_MODES.has(primaryMode) ? flightArc(f, t, 72) : greatCircle(f, t, 48),
        },
      };
    });
    return { type: "FeatureCollection" as const, features };
  }, [interEdges, byId, anchorForCountry]);

  /* Touchdown chips: where an inter-leg edge meets the focused country, a
     micro-chip at 30% along the arc names the far end ("→ PATAGONIA") — the
     re-anchored exit line is unmistakably a leg-to-leg link, not a stray. */
  const touchdowns = React.useMemo(() => {
    if (!focusCountryId) return [] as Array<{ key: string; lng: number; lat: number; label: string; color: string; out: boolean }>;
    const out: Array<{ key: string; lng: number; lat: number; label: string; color: string; out: boolean }> = [];
    for (const f of interEdgeFC.features) {
      const p = f.properties;
      const isOut = p.fromId === focusCountryId;
      const isIn = p.toId === focusCountryId;
      if (!isOut && !isIn) continue;
      const far = byId.get(isOut ? p.toId : p.fromId);
      if (!far) continue;
      const coords = f.geometry.coordinates;
      const idx = Math.round((isOut ? 0.3 : 0.7) * (coords.length - 1));
      const shortName = far.name.replace(/\s*[(—·].*$/, "").trim();
      out.push({
        key: `${p.id}-${isOut ? "out" : "in"}`,
        lng: coords[idx][0],
        lat: coords[idx][1],
        label: shortName,
        color: p.color,
        out: isOut,
      });
    }
    return out;
  }, [interEdgeFC, focusCountryId, byId]);

  // Within-country edges for ALL countries — revealed per-country by filter.
  const intraEdgeFC = React.useMemo(() => {
    const features = edges.flatMap((e) => {
      const f = byId.get(e.fromLocationId);
      const t = byId.get(e.toLocationId);
      if (!f || !t || !f.parentId || f.parentId !== t.parentId) return [];
      const modes = parseModes(e.modes);
      const primaryMode = (e.preferredMode || modes[0]?.mode || "bus") as keyof typeof MODE_COLOR;
      const preferred = (e.preferredMode ? modes.find((m) => m.mode === e.preferredMode) : modes[0]) ?? null;
      return [{
        type: "Feature" as const,
        properties: {
          id: e.id,
          color: MODE_COLOR[primaryMode] ?? MODE_FALLBACK,
          mode: primaryMode,
          status: e.bookingStatus,
          country: f.parentId,
          durationHrs: preferred?.durationHrs ?? null,
          costUsd: preferred?.costUsd ?? null,
        },
        geometry: {
          type: "LineString" as const,
          coordinates: ARC_MODES.has(primaryMode) ? flightArc(f, t, 48) : greatCircle(f, t, 32),
        },
      }];
    });
    return { type: "FeatureCollection" as const, features };
  }, [edges, byId]);

  // Ghost connectors between consecutive sub-stops with no real Edge yet.
  const inferredFC = React.useMemo(() => {
    const realPairs = new Set<string>();
    for (const e of edges) {
      realPairs.add(`${e.fromLocationId}|${e.toLocationId}`);
      realPairs.add(`${e.toLocationId}|${e.fromLocationId}`);
    }
    const byParent = new Map<string, Location[]>();
    for (const s of subs) {
      const arr = byParent.get(s.parentId!) ?? [];
      arr.push(s); // subs arrive sorted by orderIndex from the API
      byParent.set(s.parentId!, arr);
    }
    const features: any[] = [];
    for (const [parentId, list] of byParent) {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i];
        if (realPairs.has(`${a.id}|${b.id}`)) continue;
        features.push({
          type: "Feature",
          // lenKm drives opacity: short real gaps stay legible, long
          // speculative jumps fade to a whisper (visual spec §3.2).
          properties: { country: parentId, lenKm: haversineKm(a, b) },
          geometry: { type: "LineString", coordinates: greatCircle(a, b, 32) },
        });
      }
    }
    return { type: "FeatureCollection" as const, features };
  }, [edges, subs]);

  const countryFilter: any = ["==", ["get", "country"], focusCountryId ?? "__none__"];

  /* ── Hover: cursor + feature-state set imperatively (no per-mousemove
        re-render); React state only carries the tooltip's edge identity. ── */
  const hoverRef = React.useRef<{ id: string; source: string } | null>(null);
  const dimTargetsRef = React.useRef<Map<string, number>>(new Map());
  const tooltipRef = React.useRef<HTMLDivElement | null>(null);
  const lastPointRef = React.useRef({ x: 0, y: 0 });
  const [hoverEdge, setHoverEdge] = React.useState<{
    id: string; mode: string; status: string; color: string;
    durationHrs: number | null; costUsd: number | null;
  } | null>(null);

  // Entering/leaving country view: drop any stuck edge tooltip — the pointer
  // hasn't moved but the edge under it has (camera flight), so the hover
  // state is stale until the next mousemove.
  React.useEffect(() => {
    setHoverEdge(null);
    hoverRef.current = null;
  }, [mapView.kind]);

  const flowIds = React.useMemo(() => {
    const ids: string[] = [];
    if (hoverEdge) ids.push(hoverEdge.id);
    if (selectedEdgeId && selectedEdgeId !== hoverEdge?.id) ids.push(selectedEdgeId);
    return ids;
  }, [hoverEdge, selectedEdgeId]);

  /* ── Camera fit signature: changes ONLY on intentional view changes. ── */
  const countryFitKey = focusCountry
    ? `${focusCountry.id}|${focusedChildren.map((c) => c.id).join(",")}`
    : null;
  const countryFitPoints = React.useMemo(
    () => (focusCountry ? [focusCountry, ...focusedChildren] : []),
    [focusCountry, focusedChildren],
  );

  // Mount already framed on the itinerary — no fitBounds lurch after load.
  const [initialView] = React.useState<any>(() => {
    const pts = locations.filter((l) => l.status !== "DROPPED" && !l.parentId);
    if (pts.length === 0) return { longitude: 30, latitude: 10, zoom: 1.4 };
    return {
      bounds: bboxOf(pts, 2),
      fitBoundsOptions: { padding: { top: 96, bottom: 72, left: 64, right: 64 }, maxZoom: 4 },
    };
  });

  /* ── Label collision: greedy screen-space pass on moveend. ── */
  const [labelsVisible, setLabelsVisible] = React.useState<Set<string>>(() => new Set());
  const [labelPlus, setLabelPlus] = React.useState<Map<string, number>>(() => new Map());
  const onLabelsChange = React.useCallback((next: Set<string>, plus: Map<string, number>) => {
    setLabelsVisible((prev) => {
      if (prev.size === next.size) {
        let same = true;
        for (const id of next) if (!prev.has(id)) { same = false; break; }
        if (same) return prev;
      }
      return next;
    });
    setLabelPlus((prev) => {
      if (prev.size === plus.size) {
        let same = true;
        for (const [id, n] of plus) if (prev.get(id) !== n) { same = false; break; }
        if (same) return prev;
      }
      return plus;
    });
  }, []);
  const labelPins = React.useMemo(() => {
    const arr: LabelPin[] = [];
    for (const l of top) {
      const isFocused = l.id === focusCountryId;
      const isNeighbor = !!focusCountryId && !isFocused && neighborIds.has(l.id);
      const hidden = !!focusCountryId && (isFocused || !isNeighbor);
      if (hidden || isNeighbor) continue; // neighbor labels are hover-only
      const active = l.id === highlightId || l.id === selectedLocationId;
      arr.push({
        id: l.id, lng: l.lng, lat: l.lat, label: l.name,
        tier: active ? 0 : l.status === "BOOKED" ? 1 : l.status === "PLANNED" ? 2 : 3,
      });
    }
    for (const s of subs) {
      if (s.parentId !== focusCountryId) continue;
      const active = s.id === highlightId || s.id === selectedLocationId;
      const pStatus = parentById.get(s.parentId!)?.status;
      arr.push({
        id: s.id, lng: s.lng, lat: s.lat, label: s.name,
        tier: active ? 0 : pStatus === "BOOKED" ? 1 : pStatus === "PLANNED" ? 2 : 3,
      });
    }
    return arr;
  }, [top, subs, focusCountryId, neighborIds, highlightId, selectedLocationId, parentById]);

  return (
    <>
      <MapGL
        initialViewState={initialView}
        mapStyle={getMapStyle("dark") as any}
        style={{ position: "absolute", inset: 0 }}
        reuseMaps
        attributionControl={{ compact: true }}
        interactiveLayerIds={["edge-hit", "intra-edge-hit"]}
        onMouseMove={(e) => {
          const map = e.target;
          lastPointRef.current = e.point;
          if (tooltipRef.current) {
            tooltipRef.current.style.transform = `translate3d(${e.point.x + 14}px, ${e.point.y + 12}px, 0)`;
          }
          let next: { id: string; source: string } | null = null;
          let meta: typeof hoverEdge = null;
          for (const f of e.features ?? []) {
            const id = f.properties?.id as string | undefined;
            if (!id) continue;
            const source = f.layer.id === "edge-hit" ? "edges" : "intra-edges";
            // Ignore inter-country edges faded out by country view.
            if (source === "edges" && (dimTargetsRef.current.get(id) ?? 0) > 0.9) continue;
            next = { id, source };
            meta = {
              id,
              mode: String(f.properties?.mode ?? ""),
              status: String(f.properties?.status ?? ""),
              color: String(f.properties?.color ?? ""),
              durationHrs: typeof f.properties?.durationHrs === "number" ? f.properties.durationHrs : null,
              costUsd: typeof f.properties?.costUsd === "number" ? f.properties.costUsd : null,
            };
            break;
          }
          const prev = hoverRef.current;
          if (prev && prev.id !== next?.id) {
            map.setFeatureState({ source: prev.source, id: prev.id }, { hover: false });
          }
          if (next && prev?.id !== next.id) {
            map.setFeatureState({ source: next.source, id: next.id }, { hover: true });
          }
          hoverRef.current = next;
          map.getCanvas().style.cursor = next ? "pointer" : "";
          setHoverEdge((cur) => (cur?.id === next?.id ? cur : meta));
        }}
        onMouseLeave={(e) => {
          const map = e.target;
          const prev = hoverRef.current;
          if (prev) map.setFeatureState({ source: prev.source, id: prev.id }, { hover: false });
          hoverRef.current = null;
          map.getCanvas().style.cursor = "";
          setHoverEdge(null);
        }}
        onClick={(e) => {
          for (const f of e.features ?? []) {
            const id = f.properties?.id as string | undefined;
            if (!id) continue;
            if (f.layer.id === "edge-hit" && (dimTargetsRef.current.get(id) ?? 0) > 0.9) continue;
            selectEdge(id);
            return;
          }
        }}
      >
        <NavigationControl position="bottom-right" showCompass={false} />

        <ViewController
          fitKey={countryFitKey}
          points={countryFitPoints}
          worldPoints={top}
        />
        <EdgeFx
          interEdges={interEdges}
          focusCountryId={focusCountryId}
          selectedEdgeId={selectedEdgeId}
          hoverEdgeId={hoverEdge?.id ?? null}
          dimTargetsRef={dimTargetsRef}
        />
        <LabelCuller pins={labelPins} onChange={onLabelsChange} />

        {/* Inter-country edges: glow → core → direction sheen → flow → hitbox. */}
        <Source id="edges" type="geojson" data={interEdgeFC} promoteId="id" lineMetrics>
          <Layer
            id="edge-glow"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={{
              "line-color": ["get", "color"],
              "line-blur": 6,
              "line-width": ["interpolate", ["linear"], ["zoom"], 1, 5.5, 5, 7.5, 10, 10],
              "line-opacity": ["*",
                ["interpolate", ["linear"], DIM, 0, 0.38, 1, 0.02],
                ["case", HOVER_OR_SEL, 1.8, 1],
                ["case", IS_BOOKED, 1.35, 1],
              ],
            } as any}
          />
          <Layer
            id="edge-core"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={{
              "line-color": ["get", "color"],
              "line-width": CORE_WIDTH,
              "line-opacity": ["interpolate", ["linear"], DIM, 0, 0.92, 1, 0.05],
              "line-dasharray": STATUS_DASH,
            } as any}
          />
          <Layer
            id="edge-dir"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            paint={{
              "line-width": CORE_WIDTH,
              "line-gradient": ["interpolate", ["linear"], ["line-progress"],
                0, "rgba(255,255,255,0)",
                0.7, "rgba(255,255,255,0.05)",
                1, "rgba(255,255,255,0.55)",
              ],
              "line-opacity": ["interpolate", ["linear"], DIM, 0, 0.9, 1, 0],
            } as any}
          />
          <Layer
            id="edge-flow"
            type="line"
            layout={{ "line-cap": "round" }}
            filter={["in", ["get", "id"], ["literal", flowIds]] as any}
            paint={{
              "line-color": ["get", "color"],
              "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.6, 5, 2.6, 10, 3.4],
              "line-opacity": 0.95,
              "line-dasharray": DASH_STEPS[0],
            } as any}
          />
          <Layer id="edge-hit" type="line" paint={{ "line-color": "#000", "line-opacity": 0, "line-width": 16 } as any} />
        </Source>

        {/* Within-country edges — same anatomy, revealed by country filter. */}
        <Source id="intra-edges" type="geojson" data={intraEdgeFC} promoteId="id" lineMetrics>
          <Layer
            id="intra-edge-glow"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            filter={countryFilter}
            paint={{
              "line-color": ["get", "color"],
              "line-blur": 5,
              "line-width": ["interpolate", ["linear"], ["zoom"], 3, 4, 8, 7, 12, 9],
              "line-opacity": ["case", HOVER_OR_SEL, 0.5, 0.25],
            } as any}
          />
          <Layer
            id="intra-edge-core"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            filter={countryFilter}
            paint={{
              "line-color": ["get", "color"],
              "line-width": ["interpolate", ["linear"], ["zoom"],
                3, ["*", 1.6, ["case", HOVER_OR_SEL, 1.5, 1]],
                8, ["*", 2.6, ["case", HOVER_OR_SEL, 1.5, 1]],
                12, ["*", 3.4, ["case", HOVER_OR_SEL, 1.5, 1]],
              ],
              "line-opacity": ["case", HOVER_OR_SEL, 1, 0.9],
              "line-dasharray": STATUS_DASH,
            } as any}
          />
          <Layer
            id="intra-edge-dir"
            type="line"
            layout={{ "line-cap": "round", "line-join": "round" }}
            filter={countryFilter}
            paint={{
              "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.6, 8, 2.6, 12, 3.4],
              "line-gradient": ["interpolate", ["linear"], ["line-progress"],
                0, "rgba(255,255,255,0)",
                0.7, "rgba(255,255,255,0.05)",
                1, "rgba(255,255,255,0.55)",
              ],
              "line-opacity": 0.9,
            } as any}
          />
          <Layer
            id="intra-edge-flow"
            type="line"
            layout={{ "line-cap": "round" }}
            filter={["all", countryFilter, ["in", ["get", "id"], ["literal", flowIds]]] as any}
            paint={{
              "line-color": ["get", "color"],
              "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.8, 8, 2.8, 12, 3.6],
              "line-opacity": 0.95,
              "line-dasharray": DASH_STEPS[0],
            } as any}
          />
          <Layer
            id="intra-edge-hit"
            type="line"
            filter={countryFilter}
            paint={{ "line-color": "#000", "line-opacity": 0, "line-width": 16 } as any}
          />
        </Source>

        {/* Ghost connectors — deliberate dashed hint, not a rendering bug. */}
        <Source id="intra-inferred" type="geojson" data={inferredFC}>
          <Layer
            id="intra-inferred-line"
            type="line"
            filter={countryFilter}
            paint={{
              "line-color": "rgba(180,220,255,0.8)",
              "line-width": 1.6,
              // Short real gaps stay legible; long speculative jumps whisper.
              "line-opacity": ["interpolate", ["linear"], ["get", "lenKm"], 300, 0.75, 800, 0.28],
              "line-dasharray": [2, 3],
            } as any}
          />
        </Source>

        {/* Touchdown chips — name the far end where inter-leg edges meet the
            focused country ("→ PATAGONIA" leaving Rio). */}
        {touchdowns.map((t) => (
          <Marker key={t.key} longitude={t.lng} latitude={t.lat} anchor="center" style={{ zIndex: 1 }}>
            <div
              className="text-micro pointer-events-none whitespace-nowrap rounded border border-line bg-bg-raised/90 px-1.5 py-0.5 uppercase text-text-muted backdrop-blur-sm"
              style={{ borderLeft: `2px solid ${t.color}` }}
            >
              {t.out ? `→ ${t.label}` : `${t.label} →`}
            </div>
          </Marker>
        ))}

        {/* Sub-city pins — always mounted; fade/scale by view (no unmount pop). */}
        {subs.map((loc, i) => {
          const inFocus = loc.parentId === focusCountryId;
          const parent = parentById.get(loc.parentId!);
          const status = (parent?.status ?? loc.status) as LocationStatus;
          const isActive = highlightId === loc.id || selectedLocationId === loc.id;
          return (
            <Marker
              key={loc.id}
              longitude={loc.lng}
              latitude={loc.lat}
              anchor="center"
              style={{ zIndex: isActive ? 3 : 1 }}
              onClick={(e) => {
                e.originalEvent.stopPropagation();
                // A city click never re-triggers navigation — it cancels any
                // pending deep-dive and opens the city's panel instead.
                if (inFocus) { setNavLeg(null); select(loc.id); }
              }}
            >
              <MapPin
                color={STATUS_COLOR[status]}
                size={10}
                label={loc.name}
                labelVisible={labelsVisible.has(loc.id)}
                hidden={!inFocus}
                highlighted={highlightId === loc.id}
                selected={selectedLocationId === loc.id}
                delay={Math.min(i * 0.035, 0.5)}
                reduced={reduced}
                stretch={isStretchStop(loc.name)}
                seq={inFocus ? seqById.get(loc.id) ?? null : null}
                plus={labelPlus.get(loc.id)}
                tier={isActive ? 0 : status === "BOOKED" ? 1 : status === "PLANNED" ? 2 : 3}
              />
            </Marker>
          );
        })}

        {/* Country pins — all mounted; in country view the focused pin hides
            (its cities cover the geography) and only edge-neighbors remain. */}
        {top.map((loc, i) => {
          const isFocused = loc.id === focusCountryId;
          const isNeighbor = !!focusCountryId && !isFocused && neighborIds.has(loc.id);
          const hidden = !!focusCountryId && (isFocused || !isNeighbor);
          const isActive = highlightId === loc.id || selectedLocationId === loc.id;
          return (
            <Marker
              key={loc.id}
              longitude={loc.lng}
              latitude={loc.lat}
              anchor="center"
              style={{ zIndex: isActive ? 3 : 2 }}
              onClick={(e) => {
                e.originalEvent.stopPropagation();
                if (hidden) return;
                // Clicking the label chip edits the leg (panel) without
                // launching the journey; clicking the pin dives in.
                const domTarget = e.originalEvent.target as HTMLElement | null;
                if (domTarget?.closest?.("[data-pin-label]")) {
                  select(loc.id);
                  return;
                }
                // Auto deep-dive: zoom into the country, then route to the
                // leg page — no second press (owner's headline ask).
                router.prefetch(`/leg/${loc.id}`);
                enterCountry(loc.id);
                setNavLeg(loc);
              }}
            >
              <MapPin
                color={STATUS_COLOR[loc.status as LocationStatus]}
                size={16}
                label={loc.name}
                labelVisible={labelsVisible.has(loc.id)}
                hidden={hidden}
                dimmed={isNeighbor}
                highlighted={highlightId === loc.id}
                selected={selectedLocationId === loc.id}
                beacon={nextHopId === loc.id}
                labelClickable
                plus={labelPlus.get(loc.id)}
                tier={isActive ? 0 : loc.status === "BOOKED" ? 1 : loc.status === "PLANNED" ? 2 : 3}
                delay={Math.min(i * 0.035, 0.5)}
                reduced={reduced}
              />
            </Marker>
          );
        })}
      </MapGL>

      {/* Hover tooltip for edges — position driven imperatively (no re-render per mousemove). */}
      {hoverEdge && (
        <div
          ref={(el) => {
            tooltipRef.current = el;
            if (el) {
              el.style.transform = `translate3d(${lastPointRef.current.x + 14}px, ${lastPointRef.current.y + 12}px, 0)`;
            }
          }}
          className="pointer-events-none absolute left-0 top-0 z-20 flex items-center gap-2 rounded-md border border-line-strong bg-bg-panel px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[.14em] text-text-muted shadow-2 will-change-transform"
          style={{ borderLeft: `2px solid ${hoverEdge.color}` }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: hoverEdge.color }} />
          <span className="text-text">{hoverEdge.mode}</span>
          {(hoverEdge.durationHrs != null || hoverEdge.costUsd != null) && (
            <span className="tabular-nums text-text-muted">
              {hoverEdge.durationHrs != null ? `${hoverEdge.durationHrs}h` : ""}
              {hoverEdge.durationHrs != null && hoverEdge.costUsd != null ? " · " : ""}
              {hoverEdge.costUsd != null ? `$${Math.round(hoverEdge.costUsd)}` : ""}
            </span>
          )}
          <span className="text-text-dim">
            {hoverEdge.status === "BOOKED" ? "booked" : hoverEdge.status === "RESEARCHING" ? "researching" : "not booked"}
          </span>
        </div>
      )}

      {/* Scanline signature — one slow sweep, the map owns it app-wide. */}
      {!reduced && (
        <motion.div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 z-10 w-[14%]"
          style={{
            background:
              "linear-gradient(90deg, transparent, rgba(255,255,255,0.022) 50%, transparent)",
          }}
          initial={{ left: "-16%" }}
          animate={{ left: ["-16%", "104%"] }}
          transition={{ duration: 8, repeat: Infinity, ease: "linear", repeatDelay: 2 }}
        />
      )}

      {/* Country view chrome: mid-journey it announces the dive; if the
          journey is cancelled (esc) it offers the way back. */}
      <AnimatePresence>
        {mapView.kind === "country" && focusCountry && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={TWEEN_MED}
            className="pointer-events-auto absolute left-3 top-16 z-20 md:left-6"
          >
            {navLeg ? (
              <div className="flex items-center gap-2 rounded-md border border-accent-cyan/40 bg-bg-raised/85 px-3 py-2 shadow-glow-cyan backdrop-blur-sm">
                <Compass className="h-3.5 w-3.5 animate-pulseSoft text-accent-cyan" />
                <span className="font-mono text-[11px] uppercase tracking-[.14em] text-accent-cyan">
                  deep dive · {focusCountry.name}
                </span>
                <kbd className="text-micro rounded border border-line bg-bg-base px-1 py-0.5 uppercase text-text-dim">
                  esc
                </kbd>
                <span className="text-micro uppercase text-text-dim">cancel</span>
              </div>
            ) : (
              <Button variant="overlay" onClick={() => exitCountry()} title="Back to world (esc)">
                <ArrowLeft className="h-3 w-3" />
                <span>{focusCountry.name}</span>
                <span className="text-text-dim">
                  · {focusedChildren.length} {focusedChildren.length === 1 ? "city" : "cities"}
                </span>
                <kbd className="text-micro ml-1 rounded border border-line bg-bg-base px-1 py-0.5 text-text-dim">
                  esc
                </kbd>
              </Button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/* ── Camera: moves ONLY when the fit signature changes (enter/exit country,
      children added), never on hover/selection/refetch re-renders. ── */
function ViewController({
  fitKey, points, worldPoints,
}: {
  fitKey: string | null;
  points: { lat: number; lng: number }[];
  worldPoints: { lat: number; lng: number }[];
}) {
  const { current: map } = useMap();
  // Seeded with the mount-time key (useRef initializer runs once): the map
  // mounts already framed via initialViewState bounds — or keeps its reused
  // camera on tab return — so there is never a second camera move on load.
  const lastKey = React.useRef<string | null>(fitKey);

  // Returning from a leg deep-dive reuses the SAME map instance (reuseMaps),
  // so the camera arrives still framed on the country. If the view state says
  // "world" but the camera is at country zoom, glide back out — the journey's
  // return leg, continuous instead of a cut.
  const checkedReuse = React.useRef(false);
  React.useEffect(() => {
    if (!map || checkedReuse.current) return;
    checkedReuse.current = true;
    if (fitKey === null && worldPoints.length > 0 && map.getZoom() > 4.55) {
      map.fitBounds(bboxOf(worldPoints, 2), {
        padding: { top: 96, bottom: 72, left: 64, right: 64 },
        maxZoom: 4,
        duration: cameraDuration(950),
        easing: (t: number) => 1 - Math.pow(1 - t, 3),
      });
    }
  }, [map, fitKey, worldPoints]);

  React.useEffect(() => {
    if (!map) return;
    if (fitKey === lastKey.current) return;
    const wasCountry = lastKey.current !== null;
    lastKey.current = fitKey;
    const easing = (t: number) => 1 - Math.pow(1 - t, 3);
    if (fitKey && points.length > 0) {
      // Country zoom = the deep-dive handoff frame: identical bbox padding
      // to the LegMap's initial fit so the route change lands mid-glide with
      // no visible camera cut (left padding = the dossier rail's footprint).
      map.fitBounds(bboxOf(points, DEEP_DIVE_BBOX_PAD), {
        padding: DEEP_DIVE_PADDING,
        maxZoom: DEEP_DIVE_MAX_ZOOM,
        duration: cameraDuration(1100),
        easing,
      });
    } else if (!fitKey && wasCountry && worldPoints.length > 0) {
      map.fitBounds(bboxOf(worldPoints, 2), {
        padding: { top: 96, bottom: 72, left: 64, right: 64 },
        maxZoom: 4,
        duration: cameraDuration(1000),
        easing,
      });
    }
  }, [map, fitKey, points, worldPoints]);

  return null;
}

/* ── Feature-state driver: tweened country dimming, selected-edge mirror,
      and the comet-flow dash animation for the hovered/selected edge. ── */
function EdgeFx({
  interEdges, focusCountryId, selectedEdgeId, hoverEdgeId, dimTargetsRef,
}: {
  interEdges: Edge[];
  focusCountryId: string | null;
  selectedEdgeId: string | null;
  hoverEdgeId: string | null;
  dimTargetsRef: React.MutableRefObject<Map<string, number>>;
}) {
  const { current: map } = useMap();

  // Country-view dimming — tweened over 250ms so edges fade, never pop.
  const dimValues = React.useRef<Map<string, number>>(new Map());
  React.useEffect(() => {
    if (!map) return;
    const m = map.getMap();
    const targets = new Map<string, number>();
    for (const e of interEdges) {
      targets.set(
        e.id,
        focusCountryId
          ? e.fromLocationId === focusCountryId || e.toLocationId === focusCountryId ? 0.45 : 1
          : 0,
      );
    }
    dimTargetsRef.current = targets;
    const from = new Map<string, number>();
    for (const id of targets.keys()) from.set(id, dimValues.current.get(id) ?? 0);
    const dur = prefersReducedMotion() ? 0 : 250;
    let raf = 0;
    let started: number | null = null;
    const frame = (now: number) => {
      if (!m.getSource("edges")) { raf = requestAnimationFrame(frame); return; }
      if (started === null) started = now;
      const t = dur === 0 ? 1 : Math.min(1, (now - started) / dur);
      const k = 1 - Math.pow(1 - t, 3);
      for (const [id, target] of targets) {
        const f0 = from.get(id) ?? 0;
        const v = f0 + (target - f0) * k;
        dimValues.current.set(id, v);
        m.setFeatureState({ source: "edges", id }, { dim: v });
      }
      if (t < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [map, interEdges, focusCountryId, dimTargetsRef]);

  // Mirror the open EdgePanel as a 'selected' feature-state.
  const prevSelected = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!map) return;
    const m = map.getMap();
    const apply = () => {
      for (const source of ["edges", "intra-edges"]) {
        if (!m.getSource(source)) continue;
        if (prevSelected.current) m.setFeatureState({ source, id: prevSelected.current }, { selected: false });
        if (selectedEdgeId) m.setFeatureState({ source, id: selectedEdgeId }, { selected: true });
      }
      prevSelected.current = selectedEdgeId;
    };
    if (m.getSource("edges")) { apply(); return; }
    m.once("idle", apply);
    return () => { m.off("idle", apply); };
  }, [map, selectedEdgeId]);

  // Comet-flow dash cycle — only while an edge is hovered/selected, paused
  // when the tab is hidden or the user prefers reduced motion.
  const flowing = !!(hoverEdgeId || selectedEdgeId);
  React.useEffect(() => {
    if (!map || !flowing || prefersReducedMotion()) return;
    const m = map.getMap();
    let step = 0;
    const iv = window.setInterval(() => {
      if (document.hidden) return;
      step = (step + 1) % DASH_STEPS.length;
      for (const layer of ["edge-flow", "intra-edge-flow"]) {
        if (m.getLayer(layer)) m.setPaintProperty(layer, "line-dasharray", DASH_STEPS[step]);
      }
    }, 80);
    return () => window.clearInterval(iv);
  }, [map, flowing]);

  return null;
}

/* ── Label collision: greedy screen-space pass, priority-ordered, zoom-gated,
      viewport-clamped (never render half a chip), with cluster counts — when
      close-packed stops lose their labels to the culler, the surviving label
      carries a "+N" so nothing silently disappears. ── */
interface LabelPin { id: string; lng: number; lat: number; label: string; tier: number }

function LabelCuller({
  pins, onChange,
}: {
  pins: LabelPin[];
  onChange: (s: Set<string>, plus: Map<string, number>) => void;
}) {
  const { current: map } = useMap();

  React.useEffect(() => {
    if (!map) return;
    const compute = () => {
      const zoom = map.getZoom();
      const container = map.getContainer();
      const vw = container.clientWidth;
      const vh = container.clientHeight;
      const accepted: Array<{ x1: number; y1: number; x2: number; y2: number; id: string; px: number; py: number }> = [];
      const out = new Set<string>();
      const rejected: Array<{ px: number; py: number }> = [];
      const sorted = [...pins].sort((a, b) => a.tier - b.tier);
      for (const p of sorted) {
        // Zoom gates: world-wide zooms show only what matters. PLANNED
        // (tier 2) stays labeled even fully zoomed out — an itinerary of
        // unlabeled dots reads as nothing; the greedy collision pass below
        // is what keeps the coastline from crowding, not the zoom gate.
        if (zoom < 3.5 && p.tier > 2) continue; // TENTATIVE labels need zoom
        const pt = map.project([p.lng, p.lat]);
        const w = p.label.length * 6 + 16;
        const rect = { x1: pt.x - w / 2, x2: pt.x + w / 2, y1: pt.y + 8, y2: pt.y + 26 };
        // Viewport clamp: a chip that would clip the edge is dropped outright
        // (fixes the Patagonia label sliced off at the left edge).
        if (rect.x1 < 4 || rect.x2 > vw - 4 || rect.y1 < 4 || rect.y2 > vh - 4) continue;
        if (accepted.some((r) => !(rect.x2 < r.x1 || rect.x1 > r.x2 || rect.y2 < r.y1 || rect.y1 > r.y2))) {
          rejected.push({ px: pt.x, py: pt.y });
          continue;
        }
        accepted.push({ ...rect, id: p.id, px: pt.x, py: pt.y });
        out.add(p.id);
      }
      // Cluster counts: each culled label attributes itself to the nearest
      // surviving label within 28px (Santarém / Alter do Chão / Jamaraquá
      // read as "SANTARÉM +2" instead of one mystery label over three dots).
      const plus = new Map<string, number>();
      for (const r of rejected) {
        let bestId: string | null = null;
        let bestD = 28 * 28;
        for (const a of accepted) {
          const d = (a.px - r.px) ** 2 + (a.py - r.py) ** 2;
          if (d < bestD) { bestD = d; bestId = a.id; }
        }
        if (bestId) plus.set(bestId, (plus.get(bestId) ?? 0) + 1);
      }
      onChange(out, plus);
    };
    compute();
    map.on("moveend", compute);
    return () => { map.off("moveend", compute); };
  }, [map, pins, onChange]);

  return null;
}

/* ── The one pin. States: rest / hover (scale + label) / highlighted (pulse
      halo) / selected (status ring) / dimmed (neighbor) / hidden (view scope,
      fades instead of unmount-popping). `stretch` swaps the solid dot for a
      dashed capsule — a span of route, not a place. ── */
function MapPin({
  color, size, label, labelVisible, hidden, dimmed, highlighted, selected, delay, reduced, stretch,
  seq, beacon, plus, tier = 2, labelClickable,
}: {
  color: string;
  size: number;
  label: string;
  labelVisible: boolean;
  hidden: boolean;
  dimmed?: boolean;
  highlighted?: boolean;
  selected?: boolean;
  delay: number;
  reduced: boolean;
  stretch?: boolean;
  /** Itinerary order badge (country view / deep-dive parity). */
  seq?: number | null;
  /** Next-hop beacon: permanent ice pulse — "you are going HERE next". */
  beacon?: boolean;
  /** Labels culled into this one within 28px — rendered as "+N". */
  plus?: number;
  /** Label priority tier (0 active → 3 tentative) drives chip opacity. */
  tier?: number;
  /** Country pins: clicking the chip opens the panel instead of diving. */
  labelClickable?: boolean;
}) {
  const [entered, setEntered] = React.useState(false);
  const scale = hidden ? 0.3 : highlighted ? 1.2 : 1;
  const opacity = hidden ? 0 : dimmed ? 0.45 : 1;
  const chipOpacity = tier <= 0 ? 1 : tier === 1 ? 0.92 : 0.78;
  return (
    <motion.div
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale, opacity }}
      transition={entered ? SPRING_UI : { ...SPRING_UI, delay }}
      onAnimationComplete={() => { if (!entered) setEntered(true); }}
      whileHover={hidden ? undefined : { scale: scale * 1.18 }}
      className="group relative"
      style={{ pointerEvents: hidden ? "none" : "auto", cursor: "pointer" }}
    >
      {(highlighted || beacon) && !hidden && !reduced && (
        <motion.span
          className="pointer-events-none absolute rounded-full"
          style={{
            inset: -Math.round(size * 0.45),
            border: `1.5px solid ${highlighted ? color : ACCENT.ice}`,
          }}
          animate={{ scale: [0.6, 2.3], opacity: [0.7, 0] }}
          transition={{ duration: 1.6, repeat: Infinity, ease: "easeOut" }}
        />
      )}
      {selected && !hidden && (
        <span
          className="pointer-events-none absolute rounded-full"
          style={{ inset: -5, border: `2px solid ${color}`, opacity: 0.4 }}
        />
      )}
      {stretch ? (
        <div
          className="rounded-full transition-[filter,box-shadow] duration-fast ease-out group-hover:brightness-110"
          style={{
            width: size * 2.4,
            height: Math.max(6, size * 0.7),
            border: `1.5px dashed ${color}`,
            background: "rgba(3,5,10,0.55)",
            boxShadow: `0 0 ${highlighted || selected ? 14 : 6}px ${color}66`,
          }}
        />
      ) : (
        <div
          className="rounded-full border-2 border-bg-base transition-[filter,box-shadow] duration-fast ease-out group-hover:brightness-110"
          style={{
            width: size,
            height: size,
            background: color,
            boxShadow: `0 0 0 3px rgba(3,5,10,0.7), 0 0 ${highlighted || selected ? 18 : 8}px ${color}`,
          }}
        />
      )}
      {seq != null && !hidden && (
        <span
          className="pointer-events-none absolute -right-2.5 -top-2.5 flex h-4 min-w-4 items-center justify-center rounded border border-line bg-bg-panel/85 px-0.5 font-mono text-[10px] tabular-nums leading-none text-text-muted backdrop-blur-sm"
        >
          {String(seq).padStart(2, "0")}
        </span>
      )}
      <div
        data-pin-label={labelClickable ? "1" : undefined}
        className={
          "text-micro absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded border bg-bg-raised/90 px-1.5 py-0.5 uppercase text-text-muted backdrop-blur-sm transition-opacity duration-med group-hover:opacity-100 " +
          (beacon ? "border-line-focus " : "border-line ") +
          (labelClickable && !hidden ? "pointer-events-auto cursor-pointer hover:text-text " : "pointer-events-none ") +
          (labelVisible ? "" : "opacity-0")
        }
        style={labelVisible ? { opacity: chipOpacity } : undefined}
        title={labelClickable ? `${label} — click to edit this leg` : label}
      >
        {label}
        {plus ? <span className="ml-1 text-text-dim">+{plus}</span> : null}
      </div>
    </motion.div>
  );
}
