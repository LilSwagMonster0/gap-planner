"use client";
import * as React from "react";
import MapGL, { Marker, Source, Layer, NavigationControl, useMap } from "react-map-gl/maplibre";
import { motion } from "framer-motion";
import { Plane, Bus, Train, Ship, Car, Footprints } from "lucide-react";
import { STATUS_COLOR, MODE_COLOR, MODE_FALLBACK, type LocationStatus, type TransitOption } from "@/lib/types";
import { isStretchStop, parseModes } from "@/lib/utils";
import {
  greatCircle, flightArc, bboxOf, circleAround, haversineKm,
  deepDivePadding, DEEP_DIVE_BBOX_PAD, DEEP_DIVE_MAX_ZOOM,
} from "@/lib/geo";
import { getMapStyle, type MapStyleKey } from "@/lib/map-styles";
import { SPRING_UI, cameraDuration, prefersReducedMotion } from "@/lib/motion";

export interface LegLocation {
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
export interface LegEdge {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  modes: string;
  preferredMode: string | null;
  bookingStatus: string;
}
export interface ActiveStop {
  locationId: string;
  zoom?: number;
  /** Increment when re-focusing the same id, to retrigger animation. */
  nonce?: number;
}

export interface SubFocus {
  /** A specific point-of-interest to fly to (overrides activeStop while set). */
  lat: number;
  lng: number;
  zoom?: number;
  name: string;
}

export interface Transit {
  /** Drives a single camera+vehicle animation along the great-circle from `from` to `to`. */
  fromCoord: { lat: number; lng: number };
  toCoord: { lat: number; lng: number };
  fromZoom: number;
  toZoom: number;
  edgeId: string | null; // for picking the vehicle icon + glow color
  durationMs: number;
  /** Bumped each transition so even repeats re-trigger the animation. */
  nonce: number;
}

const EMPTY_FC = { type: "FeatureCollection", features: [] as any[] } as const;

/** Modes drawn as lifted arcs (matches WorldMap) — flight/ferry bow, ground
    modes hug the great-circle. */
const ARC_MODES = new Set(["flight", "ferry"]);

/** Camera padding shared by the initial frame and country-stop fits, so the
    load-in view and the first committed stop are the SAME view (no lurch).
    It is ALSO the world map's pre-navigation country frame (lib/geo), which
    is what makes the world→deep-dive route change read as one camera move.
    Left leaves room for the dossier rail; narrow screens drop the allowance. */
function cameraPadding() {
  return deepDivePadding(typeof window === "undefined" ? 1280 : window.innerWidth);
}

export function LegMap({
  leg,
  locations,
  edges,
  activeStop,
  subFocus,
  flashEdgeId,
  transit,
  mapStyleKey,
  onSelectLocation,
  onSelectEdge,
  onTransitAborted,
}: {
  leg: LegLocation;
  locations: LegLocation[];   // ALL locations (filtered later)
  edges: LegEdge[];
  activeStop: ActiveStop | null;
  /** When set, the camera flies to this POI instead of the active stop. */
  subFocus: SubFocus | null;
  /** Pulse this edge — used while crossing between stops. */
  flashEdgeId: string | null;
  /** When set, ONE driver animates the camera ALONG the great-circle from→to
   * with the vehicle marker locked to the same per-frame coordinate. The
   * standard activeStop flyTo is suspended so the two never fight. */
  transit: Transit | null;
  mapStyleKey: MapStyleKey;
  onSelectLocation: (id: string) => void;
  /** A transit line was clicked — parent opens the edge detail panel. */
  onSelectEdge: (id: string) => void;
  /** User grabbed the map mid-transit — parent clears the transit state. */
  onTransitAborted: () => void;
}) {
  const mapStyle = React.useMemo(() => getMapStyle(mapStyleKey), [mapStyleKey]);
  const visible = React.useMemo(
    () => locations.filter((l) => l.status !== "DROPPED"),
    [locations],
  );
  const children = React.useMemo(
    () => visible.filter((l) => l.parentId === leg.id),
    [visible, leg.id],
  );
  const byId = React.useMemo(() => new Map(visible.map((l) => [l.id, l])), [visible]);

  // Neighbors are top-level locations connected to this leg via edges (entry/exit).
  const neighborIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const e of edges) {
      if (e.fromLocationId === leg.id) ids.add(e.toLocationId);
      if (e.toLocationId === leg.id) ids.add(e.fromLocationId);
    }
    return ids;
  }, [edges, leg.id]);
  const neighbors = React.useMemo(
    () => visible.filter((l) => !l.parentId && neighborIds.has(l.id) && l.id !== leg.id),
    [visible, neighborIds, leg.id],
  );

  // Within-leg edges (real Edge rows between children OR between leg + child).
  const intraEdgeFC = React.useMemo(() => {
    const childIds = new Set([leg.id, ...children.map((c) => c.id)]);
    const features: any[] = [];
    for (const e of edges) {
      if (!childIds.has(e.fromLocationId) || !childIds.has(e.toLocationId)) continue;
      const f = byId.get(e.fromLocationId);
      const t = byId.get(e.toLocationId);
      if (!f || !t) continue;
      const modes = parseModes(e.modes);
      const primaryMode = (e.preferredMode || modes[0]?.mode || "bus") as keyof typeof MODE_COLOR;
      features.push({
        type: "Feature",
        properties: {
          id: e.id,
          color: MODE_COLOR[primaryMode] ?? MODE_FALLBACK,
          mode: primaryMode,
          status: e.bookingStatus,
        },
        geometry: {
          type: "LineString",
          coordinates: ARC_MODES.has(primaryMode) ? flightArc(f, t) : greatCircle(f, t),
        },
      });
    }
    return { type: "FeatureCollection" as const, features };
  }, [edges, leg.id, children, byId]);

  // Distance rings — render only when focused on a sub-city. Three rings at
  // 5/25/100 km show day-trip range at a glance. Keyed on the STOP ID (not
  // the activeStop object) so nonce bumps don't rebuild identical rings.
  const activeStopId = activeStop?.locationId ?? null;
  const ringFC = React.useMemo(() => {
    const target = activeStopId ? byId.get(activeStopId) : null;
    if (!target || !target.parentId) {
      return { type: "FeatureCollection" as const, features: [] as any[] };
    }
    const radii = [
      { km: 5, opacity: 0.55 },
      { km: 25, opacity: 0.4 },
      { km: 100, opacity: 0.25 },
    ];
    return {
      type: "FeatureCollection" as const,
      features: radii.map((r) => ({
        type: "Feature" as const,
        properties: { km: r.km, opacity: r.opacity },
        geometry: {
          type: "LineString" as const,
          coordinates: circleAround({ lat: target.lat, lng: target.lng }, r.km * 1000),
        },
      })),
    };
  }, [activeStopId, byId]);

  // Inferred dashed connectors between consecutive children with no real edge.
  const inferredFC = React.useMemo(() => {
    const realPairs = new Set<string>();
    for (const e of edges) {
      realPairs.add(`${e.fromLocationId}|${e.toLocationId}`);
      realPairs.add(`${e.toLocationId}|${e.fromLocationId}`);
    }
    const features: any[] = [];
    for (let i = 1; i < children.length; i++) {
      const a = children[i - 1], b = children[i];
      if (realPairs.has(`${a.id}|${b.id}`)) continue;
      features.push({
        type: "Feature",
        // lenKm fades long speculative jumps to a whisper (matches WorldMap).
        properties: { lenKm: haversineKm(a, b) },
        geometry: { type: "LineString", coordinates: greatCircle(a, b, 48) },
      });
    }
    return { type: "FeatureCollection" as const, features };
  }, [children, edges]);

  // Itinerary-order index per child — drives the sequence badge on each pin,
  // giving the deep-dive map the same numbered-route reading as country view.
  const seqById = React.useMemo(() => {
    const m = new Map<string, number>();
    children.forEach((c, i) => m.set(c.id, i + 1));
    return m;
  }, [children]);

  // Nights per child → the "2N" day-count chip.
  const nightsById = React.useMemo(() => {
    const m = new Map<string, number>();
    for (const c of children) {
      if (!c.arrivalDate || !c.departureDate) { m.set(c.id, 0); continue; }
      const ms = new Date(c.departureDate).getTime() - new Date(c.arrivalDate).getTime();
      m.set(c.id, Math.max(0, Math.round(ms / 86_400_000)));
    }
    return m;
  }, [children]);

  // Entry/exit edges (this leg ↔ neighbor) — drawn faded so user sees how they got in/out.
  // The leg-side endpoint is re-anchored from the country's seeded centroid to
  // the child city nearest the far endpoint (the itinerary's actual entry/exit
  // city — e.g. Brazil→Patagonia leaves from Rio, not a point near Recife).
  const anchorForLeg = React.useCallback(
    (loc: LegLocation, far: LegLocation): LegLocation => {
      if (loc.id !== leg.id || children.length === 0) return loc;
      let best = children[0];
      let bestD = Infinity;
      for (const c of children) {
        const d = (c.lat - far.lat) ** 2 + (c.lng - far.lng) ** 2;
        if (d < bestD) { bestD = d; best = c; }
      }
      return best;
    },
    [leg.id, children],
  );
  const ioEdgeFC = React.useMemo(() => {
    const features: any[] = [];
    for (const e of edges) {
      const isInbound = e.toLocationId === leg.id;
      const isOutbound = e.fromLocationId === leg.id;
      if (!isInbound && !isOutbound) continue;
      const f0 = byId.get(e.fromLocationId);
      const t0 = byId.get(e.toLocationId);
      if (!f0 || !t0) continue;
      const f = anchorForLeg(f0, t0);
      const t = anchorForLeg(t0, f0);
      const modes = parseModes(e.modes);
      const primaryMode = (e.preferredMode || modes[0]?.mode || "flight") as keyof typeof MODE_COLOR;
      features.push({
        type: "Feature",
        properties: {
          id: e.id,
          color: MODE_COLOR[primaryMode] ?? MODE_FALLBACK,
          mode: primaryMode,
          direction: isInbound ? "in" : "out",
        },
        geometry: {
          type: "LineString",
          coordinates: ARC_MODES.has(primaryMode) ? flightArc(f, t) : greatCircle(f, t),
        },
      });
    }
    return { type: "FeatureCollection" as const, features };
  }, [edges, leg.id, byId, anchorForLeg]);

  // Flash line — ONE persistent source whose data swaps (no GPU source churn
  // mid-transit). Oriented along the actual direction of travel so the
  // dash-flow comet reads prev → current, not the edge's authored direction.
  const flashFC = React.useMemo(() => {
    const e = flashEdgeId ? edges.find((x) => x.id === flashEdgeId) : null;
    if (!e) return EMPTY_FC as any;
    const f = byId.get(e.fromLocationId);
    const t = byId.get(e.toLocationId);
    if (!f || !t) return EMPTY_FC as any;
    let a = f, b = t;
    if (transit) {
      const d2 = (p: { lat: number; lng: number }, q: { lat: number; lng: number }) =>
        (p.lat - q.lat) ** 2 + (p.lng - q.lng) ** 2;
      if (d2(transit.fromCoord, t) < d2(transit.fromCoord, f)) { a = t; b = f; }
    }
    const modes = parseModes(e.modes);
    const mode = (e.preferredMode || modes[0]?.mode || "flight") as keyof typeof MODE_COLOR;
    return {
      type: "FeatureCollection" as const,
      features: [{
        type: "Feature" as const,
        properties: { color: MODE_COLOR[mode] ?? MODE_FALLBACK },
        geometry: {
          type: "LineString" as const,
          // Same bowed arc as the rendered edge for flight/ferry, so the
          // flash line (and the vehicle riding it) sit ON the drawn edge.
          coordinates: ARC_MODES.has(mode) ? flightArc(a, b, 96) : greatCircle(a, b, 96),
        },
      }],
    };
  }, [flashEdgeId, transit, edges, byId]);
  const flashActive = flashFC.features.length > 0;

  return (
    <MapGL
      initialViewState={{
        // Identical bbox + padding to the world map's country-zoom handoff
        // frame (lib/geo constants). The page opens ON that frame so the
        // route change from world→deep-dive reads as one continuous move.
        bounds: bboxOf([leg, ...children], DEEP_DIVE_BBOX_PAD),
        fitBoundsOptions: {
          padding: cameraPadding(),
          maxZoom: children.length > 0 ? DEEP_DIVE_MAX_ZOOM : 5.5,
        },
      }}
      mapStyle={mapStyle as any}
      style={{ position: "absolute", inset: 0 }}
      attributionControl={{ compact: true }}
      reuseMaps
      // Invisible fat hitboxes sit on top of the 2px transit lines — a 2px
      // target is unclickable on a trackpad, let alone a phone.
      interactiveLayerIds={["intra-edge-hit", "io-edge-hit"]}
      onMouseMove={(e) => {
        e.target.getCanvas().style.cursor = (e.features?.length ?? 0) > 0 ? "pointer" : "";
      }}
      onClick={(e) => {
        for (const f of e.features ?? []) {
          const id = f.properties?.id as string | undefined;
          if (id) { onSelectEdge(id); return; }
        }
      }}
    >
      <NavigationControl position="bottom-right" showCompass={false} />

      <CameraController
        cities={children}
        activeStop={activeStop}
        subFocus={subFocus}
        transit={transit}
        getById={(id) => byId.get(id) ?? null}
      />

      {/* ONE driver: camera + vehicle share the same per-frame coordinate. */}
      {transit && (
        <TransitDriver
          key={transit.nonce}
          transit={transit}
          edges={edges}
          onAborted={onTransitAborted}
        />
      )}

      {/* When a sub-tour POI is active, drop a glowing pin at its coords. */}
      {subFocus && (
        <Marker longitude={subFocus.lng} latitude={subFocus.lat} anchor="center">
          <SubFocusPin label={subFocus.name} />
        </Marker>
      )}

      {/* Distance rings (5/25/100 km) — only visible at city zoom. */}
      <Source id="distance-rings" type="geojson" data={ringFC}>
        <Layer
          id="distance-rings-line"
          type="line"
          paint={{
            "line-color": "rgba(109, 243, 255, 0.6)",
            "line-width": 1,
            "line-opacity": ["get", "opacity"],
            "line-dasharray": [2, 3],
          }}
        />
      </Source>

      {/* Entry/exit edges — faded, behind everything else. */}
      <Source id="io-edges" type="geojson" data={ioEdgeFC}>
        <Layer
          id="io-edge-line"
          type="line"
          paint={{
            "line-color": ["get", "color"],
            "line-width": 1.6,
            "line-opacity": 0.45,
            "line-dasharray": ["case", ["==", ["get", "mode"], "hitchhike"], ["literal", [2, 2]], ["literal", [1, 0]]],
          }}
        />
        <Layer
          id="io-edge-hit"
          type="line"
          paint={{ "line-color": "#000", "line-opacity": 0, "line-width": 18 } as any}
        />
      </Source>

      {/* Inferred dashed within-leg connectors (no real Edge yet). */}
      <Source id="inferred" type="geojson" data={inferredFC}>
        <Layer
          id="inferred-line"
          type="line"
          paint={{
            "line-color": "rgba(180,220,255,0.8)",
            "line-width": 1.6,
            "line-opacity": ["interpolate", ["linear"], ["get", "lenKm"], 300, 0.7, 800, 0.25],
            "line-dasharray": [2, 3],
          }}
        />
      </Source>

      {/* Real intra-leg edges — solid, mode-colored. */}
      <Source id="intra-edges" type="geojson" data={intraEdgeFC}>
        <Layer
          id="intra-line"
          type="line"
          paint={{
            "line-color": ["get", "color"],
            "line-width": 2,
            "line-opacity": 0.95,
            "line-dasharray": ["case", ["==", ["get", "mode"], "hitchhike"], ["literal", [2, 2]], ["literal", [1, 0]]],
          }}
        />
        <Layer
          id="intra-edge-hit"
          type="line"
          paint={{ "line-color": "#000", "line-opacity": 0, "line-width": 18 } as any}
        />
      </Source>

      {/* Flash overlay — persistent source, three layers: soft glow, bright
          core, and an animated dash-flow comet that reads direction. */}
      <Source id="flash" type="geojson" data={flashFC}>
        <Layer
          id="flash-glow"
          type="line"
          paint={{
            "line-color": ["get", "color"],
            "line-width": 9,
            "line-blur": 6,
            "line-opacity": 0.3,
          }}
        />
        <Layer
          id="flash-core"
          type="line"
          paint={{
            "line-color": ["get", "color"],
            "line-width": 2.6,
            "line-opacity": 0.9,
          }}
        />
        <Layer
          id="flash-flow"
          type="line"
          paint={{
            "line-color": "rgb(230 241 255)",
            "line-width": 2.2,
            "line-opacity": 0.9,
            "line-dasharray": [0, 4, 3],
          }}
        />
      </Source>
      <FlashFlowAnimator active={flashActive} />

      {/* Neighbor pins — dimmed geographic context; labels on hover only. */}
      {neighbors.map((loc) => (
        <Marker
          key={loc.id}
          longitude={loc.lng}
          latitude={loc.lat}
          anchor="center"
          onClick={(e) => { e.originalEvent.stopPropagation(); onSelectLocation(loc.id); }}
        >
          <NeighborPin label={loc.name} status={loc.status as LocationStatus} />
        </Marker>
      ))}

      {/* Sub-cities — the stars of the show. The leg's own country pin is
          intentionally never rendered here; the deep-dive page IS the country. */}
      {children.map((c) => (
        <Marker
          key={c.id}
          longitude={c.lng}
          latitude={c.lat}
          anchor="center"
          onClick={(e) => { e.originalEvent.stopPropagation(); onSelectLocation(c.id); }}
        >
          <CityPin
            label={c.name}
            status={c.status as LocationStatus}
            active={activeStop?.locationId === c.id}
            stretch={isStretchStop(c.name)}
            seq={isStretchStop(c.name) ? null : seqById.get(c.id) ?? null}
            nights={nightsById.get(c.id) ?? 0}
          />
        </Marker>
      ))}
    </MapGL>
  );
}

function CameraController({
  cities, activeStop, subFocus, transit, getById,
}: {
  cities: LegLocation[];
  activeStop: ActiveStop | null;
  subFocus: SubFocus | null;
  transit: Transit | null;
  getById: (id: string) => LegLocation | null;
}) {
  const { current: map } = useMap();
  const lastStopKey = React.useRef<string>("");
  const lastSubKey = React.useRef<string>("");

  // Active stop change → ONE intentional camera move. Country stops frame
  // the whole leg (identical bounds to the initial view, so the seeded
  // first stop causes no visible move); city stops fly to the pin. Skipped
  // entirely when a transit is driving toward the same destination — the
  // TransitDriver owns the camera for that hop, start to finish.
  React.useEffect(() => {
    if (!map || !activeStop) return;
    const target = getById(activeStop.locationId);
    if (!target) return;
    const key = `${activeStop.locationId}|${activeStop.nonce ?? 0}`;
    if (key === lastStopKey.current) return;
    lastStopKey.current = key;
    lastSubKey.current = "";
    if (
      transit &&
      Math.abs(transit.toCoord.lat - target.lat) < 1e-6 &&
      Math.abs(transit.toCoord.lng - target.lng) < 1e-6
    ) {
      return; // arrival is the transit animation's job
    }
    if (!target.parentId && activeStop.zoom == null) {
      map.fitBounds(bboxOf([target, ...cities], DEEP_DIVE_BBOX_PAD), {
        padding: cameraPadding(),
        duration: cameraDuration(1100),
        maxZoom: cities.length > 0 ? DEEP_DIVE_MAX_ZOOM : 5.5,
        essential: true,
      });
      return;
    }
    map.flyTo({
      center: [target.lng, target.lat],
      zoom: activeStop.zoom ?? (target.parentId ? 10 : 4.2),
      duration: cameraDuration(1400),
      essential: true,
      curve: 1.4,
    });
  }, [map, activeStop, transit, getById, cities]);

  // Sub-focus change → zoom in tighter on a POI without changing the stop.
  // Waits out a running transit WITHOUT consuming the key, so the flight
  // fires as soon as the transit clears.
  React.useEffect(() => {
    if (!map || !subFocus || transit) return;
    const key = `${subFocus.lat}|${subFocus.lng}|${subFocus.name}`;
    if (key === lastSubKey.current) return;
    lastSubKey.current = key;
    map.flyTo({
      center: [subFocus.lng, subFocus.lat],
      zoom: subFocus.zoom ?? 13.5,
      duration: cameraDuration(1600),
      essential: true,
      curve: 1.2,
    });
  }, [map, subFocus, transit]);

  return null;
}

// Vehicle icons keyed by transit mode.
const VEHICLE_ICON: Record<string, React.ElementType> = {
  flight: Plane,
  bus: Bus,
  train: Train,
  ferry: Ship,
  drive: Car,
  hitchhike: Car,
  walk: Footprints,
};

/**
 * The single transit driver: one RAF computes an eased, continuously
 * interpolated position along the (antimeridian-unwrapped) great-circle,
 * jumps the camera there, and renders the vehicle Marker at the SAME
 * coordinate — so the vehicle sits locked to screen center while the map
 * slides underneath. Zoom follows a C1-continuous curve (linear ramp with
 * a sinusoidal dip out mid-flight — no velocity kink at the midpoint).
 * User input (drag / wheel / double-click) cancels cleanly.
 */
function TransitDriver({
  transit, edges, onAborted,
}: {
  transit: Transit;
  edges: LegEdge[];
  onAborted: () => void;
}) {
  const { current: map } = useMap();
  const [frame, setFrame] = React.useState<{ lng: number; lat: number; bearing: number } | null>(null);

  const e = transit.edgeId ? edges.find((x) => x.id === transit.edgeId) : null;
  const modes = e ? parseModes(e.modes) : [];
  const mode = (e?.preferredMode || modes[0]?.mode || "flight") as keyof typeof MODE_COLOR;
  const Icon = VEHICLE_ICON[mode] ?? Plane;
  const color = MODE_COLOR[mode] ?? MODE_FALLBACK;

  // lib/geo paths are already antimeridian-unwrapped (lng > 180 possible) —
  // lerp them as-is, never re-normalize into [-180, 180]. Flight/ferry ride
  // the same bowed flightArc the flash line draws, so the vehicle stays ON it.
  const path = React.useMemo(
    () =>
      ARC_MODES.has(mode)
        ? flightArc(transit.fromCoord, transit.toCoord, 128)
        : greatCircle(transit.fromCoord, transit.toCoord, 128),
    [transit.fromCoord, transit.toCoord, mode],
  );

  React.useEffect(() => {
    if (!map || path.length < 2) return;

    // Reduced motion: one quiet cut to the destination, no vehicle ride.
    if (prefersReducedMotion()) {
      map.easeTo({
        center: [transit.toCoord.lng, transit.toCoord.lat],
        zoom: transit.toZoom,
        duration: 0,
      });
      return;
    }

    const distKm = haversineKm(transit.fromCoord, transit.toCoord);
    const dip = Math.min(2.5, distKm / 1500 + 0.8);
    const startTs = performance.now();
    const lastIdx = path.length - 1;
    let raf = 0;
    let done = false;

    const abort = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      onAborted(); // parent clears transit → this component unmounts
    };
    map.on("dragstart", abort);
    map.on("wheel", abort);
    map.on("dblclick", abort);

    const tick = (now: number) => {
      if (done) return;
      const p = Math.min(1, (now - startTs) / transit.durationMs);
      const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      // Continuous interpolation along the path — no floor-index jumps.
      const idxF = eased * lastIdx;
      const i = Math.min(lastIdx - 1, Math.floor(idxF));
      const frac = idxF - i;
      const lng = path[i][0] + (path[i + 1][0] - path[i][0]) * frac;
      const lat = path[i][1] + (path[i + 1][1] - path[i][1]) * frac;
      const zoom = Math.max(
        1.8,
        transit.fromZoom + (transit.toZoom - transit.fromZoom) * eased - dip * Math.sin(Math.PI * eased),
      );
      map.jumpTo({ center: [lng, lat], zoom });
      // Heading from the local path tangent (mercator-ish lat correction).
      const dy = path[i + 1][1] - path[i][1];
      const dx = (path[i + 1][0] - path[i][0]) * Math.cos((lat * Math.PI) / 180);
      const bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
      setFrame({ lng, lat, bearing });
      if (p < 1) raf = requestAnimationFrame(tick);
      else done = true;
    };
    raf = requestAnimationFrame(tick);

    return () => {
      done = true;
      cancelAnimationFrame(raf);
      map.off("dragstart", abort);
      map.off("wheel", abort);
      map.off("dblclick", abort);
    };
  }, [map, transit, path, onAborted]);

  if (!frame) return null;
  const rotation = mode === "flight" || mode === "ferry" ? frame.bearing : 0;

  return (
    <Marker longitude={frame.lng} latitude={frame.lat} anchor="center">
      <div className="pointer-events-none relative" style={{ transform: `rotate(${rotation}deg)` }}>
        <div
          className="absolute inset-0 rounded-full blur-md"
          style={{ background: color, opacity: 0.55, transform: "scale(2.4)" }}
        />
        <div
          className="relative flex h-7 w-7 items-center justify-center rounded-full border-2 border-bg-base"
          style={{ background: color, boxShadow: `0 0 0 2px rgba(3,5,10,0.7), 0 0 18px ${color}` }}
        >
          <Icon className="h-4 w-4 text-bg-base" />
        </div>
      </div>
    </Marker>
  );
}

// Classic MapLibre dash-flow: cycle precomputed dash patterns so the gap
// appears to travel along the line — a cheap directional comet, no packages.
const DASH_SEQ: number[][] = [
  [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5],
  [3, 4, 0], [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2],
  [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
];

function FlashFlowAnimator({ active }: { active: boolean }) {
  const { current: map } = useMap();
  React.useEffect(() => {
    if (!map || !active || prefersReducedMotion()) return;
    let step = 0;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      const m = map.getMap();
      if (!m || !m.getLayer("flash-flow")) return;
      step = (step + 1) % DASH_SEQ.length;
      m.setPaintProperty("flash-flow", "line-dasharray", DASH_SEQ[step]);
    }, 80);
    return () => window.clearInterval(id);
  }, [map, active]);
  return null;
}

function CityPin({
  label, status, active, stretch, seq, nights,
}: {
  label: string;
  status: LocationStatus;
  active: boolean;
  stretch?: boolean;
  seq?: number | null;
  nights?: number;
}) {
  const color = STATUS_COLOR[status];
  return (
    <motion.div
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: active ? 1.6 : 1, opacity: 1 }}
      whileHover={{ scale: active ? 1.6 : 1.18 }}
      transition={SPRING_UI}
      className="group relative cursor-pointer"
    >
      {active && (
        <motion.div
          initial={{ scale: 0.6, opacity: 0.9 }}
          animate={{ scale: 2.4, opacity: 0 }}
          transition={{ duration: 1.6, repeat: Infinity }}
          className="absolute inset-0 rounded-full"
          style={{ background: color }}
        />
      )}
      {stretch ? (
        /* A span of route (e.g. "Salvador → Rio coast"), not a city — dashed
           capsule, hollow, so it never reads as a point destination. */
        <div
          className="relative rounded-full"
          style={{
            width: active ? 30 : 24,
            height: active ? 9 : 7,
            border: `1.5px dashed ${color}`,
            background: "rgba(3,5,10,0.55)",
            boxShadow: `0 0 ${active ? 14 : 6}px ${color}66`,
          }}
        />
      ) : (
        <div
          className="relative rounded-full border border-bg-base"
          style={{
            width: active ? 13 : 10,
            height: active ? 13 : 10,
            background: color,
            boxShadow: `0 0 0 2px rgba(3,5,10,0.65), 0 0 ${active ? 18 : 8}px ${color}`,
          }}
        />
      )}
      {/* Itinerary-order badge — the numbered-route reading (spec §3.3/§5.1). */}
      {seq != null && !stretch && (
        <span className="pointer-events-none absolute -right-2.5 -top-2.5 flex h-4 min-w-4 items-center justify-center rounded border border-line bg-bg-panel/90 px-0.5 font-mono text-[10px] tabular-nums leading-none text-text-muted backdrop-blur-sm">
          {String(seq).padStart(2, "0")}
        </span>
      )}
      <div className="pointer-events-none absolute left-1/2 top-full mt-0.5 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded border border-line bg-bg-raised/90 px-1 py-0.5 font-mono text-[10px] uppercase tracking-[.08em] text-text-muted backdrop-blur-sm transition-colors group-hover:text-text">
        <span>{label}</span>
        {nights ? <span className="text-text-dim">· {nights}N</span> : null}
      </div>
    </motion.div>
  );
}

function SubFocusPin({ label }: { label: string }) {
  return (
    <motion.div
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0, opacity: 0 }}
      transition={SPRING_UI}
      className="relative pointer-events-none"
    >
      <motion.div
        initial={{ scale: 0.4, opacity: 0.8 }}
        animate={{ scale: 2.6, opacity: 0 }}
        transition={{ duration: 1.6, repeat: Infinity }}
        className="absolute inset-0 rounded-full bg-accent-amber"
      />
      <div
        className="relative h-3 w-3 rounded-full border-2 border-bg-base"
        style={{
          background: "rgb(255 197 107)",
          boxShadow: "0 0 0 2px rgba(3,5,10,0.6), 0 0 14px rgb(255 197 107)",
        }}
      />
      <div className="pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-accent-amber/40 bg-bg-raised/95 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[.08em] text-text backdrop-blur-sm">
        {label}
      </div>
    </motion.div>
  );
}

function NeighborPin({ label, status }: { label: string; status: LocationStatus }) {
  const color = STATUS_COLOR[status];
  return (
    <div className="group relative cursor-pointer opacity-50 transition-opacity hover:opacity-90">
      <div
        className="rounded-full border-2 border-bg-base"
        style={{
          width: 12,
          height: 12,
          background: color,
          boxShadow: `0 0 0 2px rgba(3,5,10,0.6), 0 0 6px ${color}`,
        }}
      />
      {/* Label on hover only — neighbor names are context, not content. */}
      <div className="pointer-events-none absolute left-1/2 top-full mt-0.5 -translate-x-1/2 whitespace-nowrap rounded border border-line bg-bg-raised/70 px-1 py-0.5 font-mono text-[10px] uppercase tracking-[.08em] text-text-dim opacity-0 transition-opacity group-hover:opacity-100">
        {label}
      </div>
    </div>
  );
}
