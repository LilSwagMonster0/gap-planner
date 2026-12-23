// Geometry helpers for the world + leg maps.
//
// ANTIMERIDIAN CONTRACT: every path returned here is "unwrapped" — consecutive
// longitudes never jump by more than 180°, so a Tokyo→Honolulu leg comes back
// as 139…205, not 139…-155 (which MapLibre would draw as a line across the
// whole world). MapLibre renders lng > 180 on the adjacent world copy
// seamlessly. Do NOT re-normalize these values into [-180, 180] before
// handing them to a GeoJSON source or fitBounds.

/** Unwrap a longitude sequence in place so consecutive deltas stay < 180°. */
function unwrapLngs(path: number[][]): number[][] {
  for (let i = 1; i < path.length; i++) {
    let lng = path[i][0];
    const prev = path[i - 1][0];
    while (lng - prev > 180) lng -= 360;
    while (lng - prev < -180) lng += 360;
    path[i][0] = lng;
  }
  return path;
}

// Discrete points along a great-circle arc between two coords.
// MapLibre will render this as a smooth curve when projected.
export function greatCircle(
  a: { lng: number; lat: number },
  b: { lng: number; lat: number },
  steps = 64,
): number[][] {
  const toRad = (x: number) => (x * Math.PI) / 180;
  const toDeg = (x: number) => (x * 180) / Math.PI;
  const lat1 = toRad(a.lat), lon1 = toRad(a.lng);
  const lat2 = toRad(b.lat), lon2 = toRad(b.lng);
  const d = 2 * Math.asin(Math.sqrt(
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2
  ));
  const out: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    if (d === 0) { out.push([a.lng, a.lat]); continue; }
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
    const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
    const z = A * Math.sin(lat1) + B * Math.sin(lat2);
    const lat = Math.atan2(z, Math.sqrt(x * x + y * y));
    const lon = Math.atan2(y, x);
    out.push([toDeg(lon), toDeg(lat)]);
  }
  return unwrapLngs(out);
}

// A great-circle path bowed perpendicular to its chord — the "lifted" flight
// arc. Even short hops visibly curve, which separates flight/ferry legs from
// ground transit and from the basemap graticule. Endpoints stay exactly on
// the two pins (sin(0) = sin(π) = 0). The bow direction is deterministic for
// both A→B and B→A so an edge never flips when data reorders.
export function flightArc(
  a: { lng: number; lat: number },
  b: { lng: number; lat: number },
  steps = 64,
  lift?: number,
): number[][] {
  const path = greatCircle(a, b, steps);
  const x0 = path[0][0], y0 = path[0][1];
  const x1 = path[path.length - 1][0], y1 = path[path.length - 1][1];
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len === 0) return path;
  let nx = -dy / len, ny = dx / len;
  if (ny < 0 || (ny === 0 && nx < 0)) { nx = -nx; ny = -ny; } // always bow poleward/up
  const liftDeg = lift ?? Math.min(Math.max(len * 0.15, 0.5), 6);
  return path.map((p, i) => {
    const f = i / (path.length - 1);
    const off = liftDeg * Math.sin(Math.PI * f);
    return [p[0] + nx * off, Math.max(-85, Math.min(85, p[1] + ny * off))];
  });
}

// Polygon approximating a circle of radius `radiusM` meters around `center`.
// Returns a closed ring of [lng, lat] pairs suitable for a GeoJSON LineString.
// Used to render day-trip range rings on the deep-dive map.
export function circleAround(
  center: { lat: number; lng: number },
  radiusM: number,
  steps = 96,
): number[][] {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const toDeg = (x: number) => (x * 180) / Math.PI;
  const lat1 = toRad(center.lat);
  const lon1 = toRad(center.lng);
  const d = radiusM / R; // angular distance
  const out: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const brg = (2 * Math.PI * i) / steps;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(brg) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
      );
    out.push([toDeg(lon2), toDeg(lat2)]);
  }
  return unwrapLngs(out);
}

/** Great-circle distance in km — shared by edge styling (ghost-connector
    fade by length) and transit duration scaling. */
export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// The deep-dive camera frame, shared by the WorldMap's pre-navigation country
// zoom AND the LegMap's initial/country fit. Clicking a country on the world
// map zooms into THIS frame, then routes to /leg/<id> whose map opens on the
// SAME frame (map instance is reused via reuseMaps) — the whole journey reads
// as one continuous camera move. left leaves room for the dossier rail.
export const DEEP_DIVE_PADDING = { top: 96, right: 88, bottom: 96, left: 352 };
export const DEEP_DIVE_BBOX_PAD = 0.4;
export const DEEP_DIVE_MAX_ZOOM = 7.5;

/** Same frame, but safe for narrow containers — maplibre throws when padding
    exceeds the canvas, and the 352px rail allowance only exists on desktop. */
export function deepDivePadding(containerWidth: number) {
  return containerWidth >= 900
    ? DEEP_DIVE_PADDING
    : { top: 72, right: 40, bottom: 96, left: 40 };
}

// Bounding box from a list of {lat,lng}. Used for fitBounds. Antimeridian-
// aware: if the points are narrower when shifted into [0, 360) (a Pacific
// itinerary), the returned box uses unwrapped longitudes (> 180 allowed —
// MapLibre's fitBounds handles them correctly).
export function bboxOf(points: { lat: number; lng: number }[], padDeg = 4): [[number, number], [number, number]] {
  const lats = points.map((p) => p.lat);
  let lngs = points.map((p) => p.lng);
  if (lngs.length > 1) {
    const span = Math.max(...lngs) - Math.min(...lngs);
    const shifted = lngs.map((l) => (l < 0 ? l + 360 : l));
    const shiftedSpan = Math.max(...shifted) - Math.min(...shifted);
    if (shiftedSpan < span) lngs = shifted;
  }
  return [
    [Math.min(...lngs) - padDeg, Math.max(-85, Math.min(...lats) - padDeg)],
    [Math.max(...lngs) + padDeg, Math.min(85, Math.max(...lats) + padDeg)],
  ];
}
