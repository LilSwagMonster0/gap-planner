// MapLibre style dictionary — the single source of basemap styles for BOTH
// the world map and the deep-dive map. All four styles use keyless raster
// tile providers. Selection persists in localStorage (leg switcher).
//
// Every style ships:
//  - a background layer in the app's --bg-0 so unloaded tiles read as the
//    HUD's dark base instead of a light void,
//  - raster-fade-duration so tiles fade in over that base (no hard pops).
//
// NOTE (2026-10-11): CARTO retired its keyless basemap tier — every
// basemaps.cartocdn.com request now returns an "API KEY REQUIRED" watermark
// tile (served with HTTP 200, so nothing errors; the map just fills with
// watermarks). Replaced with Esri's keyless canvas basemaps, which split the
// map into a label-free Base + a Reference overlay carrying place names, so
// each style overlays the two.

export type MapStyleKey = "default" | "dark" | "satellite" | "topo";

export const MAP_STYLE_LABEL: Record<MapStyleKey, string> = {
  default: "Default",
  dark: "Dark",
  satellite: "Satellite",
  topo: "Topo",
};

/** Matches --bg-0 in app/globals.css. */
const APP_BG = "#03050a";

interface MapStyleSpec {
  version: 8;
  sources: Record<string, any>;
  layers: any[];
}

function rasterStyle(opts: {
  tiles: string[];
  attribution: string;
  /** Optional label/reference tiles drawn on top of the base. */
  overlayTiles?: string[];
  maxzoom?: number;
  saturation?: number;
  brightnessMin?: number;
  brightnessMax?: number;
}): MapStyleSpec {
  const sources: Record<string, any> = {
    "raster": {
      type: "raster",
      tiles: opts.tiles,
      tileSize: 256,
      attribution: opts.attribution,
      maxzoom: opts.maxzoom ?? 19,
    },
  };
  const layers: any[] = [
    {
      id: "bg",
      type: "background",
      paint: { "background-color": APP_BG },
    },
    {
      id: "raster-layer",
      type: "raster",
      source: "raster",
      paint: {
        "raster-saturation": opts.saturation ?? 0,
        "raster-brightness-min": opts.brightnessMin ?? 0,
        "raster-brightness-max": opts.brightnessMax ?? 1,
        "raster-fade-duration": 300,
      },
    },
  ];
  if (opts.overlayTiles) {
    sources["raster-labels"] = {
      type: "raster",
      tiles: opts.overlayTiles,
      tileSize: 256,
      maxzoom: opts.maxzoom ?? 19,
    };
    layers.push({
      id: "raster-labels-layer",
      type: "raster",
      source: "raster-labels",
      paint: { "raster-fade-duration": 300 },
    });
  }
  return { version: 8, sources, layers };
}

/** Esri ArcGIS Online basemaps — keyless for non-commercial use. */
const esri = (service: string) =>
  [`https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`];

const ESRI_ATTRIBUTION = "&copy; OpenStreetMap contributors | Tiles &copy; Esri";

export const MAP_STYLES: Record<MapStyleKey, MapStyleSpec> = {
  // Esri Light Gray Canvas (base + labels) — the light option.
  default: rasterStyle({
    tiles: esri("Canvas/World_Light_Gray_Base"),
    overlayTiles: esri("Canvas/World_Light_Gray_Reference"),
    attribution: ESRI_ATTRIBUTION,
    maxzoom: 16,
    brightnessMax: 0.95,
  }),
  // Esri Dark Gray Canvas (base + labels) — the Sol-HQ aesthetic; the world
  // map's basemap.
  dark: rasterStyle({
    tiles: esri("Canvas/World_Dark_Gray_Base"),
    overlayTiles: esri("Canvas/World_Dark_Gray_Reference"),
    attribution: ESRI_ATTRIBUTION,
    maxzoom: 16,
    brightnessMax: 0.95,
  }),
  // Esri World Imagery + place/boundary labels — free for non-commercial.
  satellite: rasterStyle({
    tiles: esri("World_Imagery"),
    overlayTiles: esri("Reference/World_Boundaries_and_Places"),
    attribution: "Tiles &copy; Esri",
    brightnessMin: 0.0,
    brightnessMax: 0.95,
  }),
  // OpenTopoMap — open, slow but pretty.
  topo: rasterStyle({
    tiles: [
      "https://a.tile.opentopomap.org/{z}/{x}/{y}.png",
      "https://b.tile.opentopomap.org/{z}/{x}/{y}.png",
      "https://c.tile.opentopomap.org/{z}/{x}/{y}.png",
    ],
    attribution: "&copy; OpenStreetMap contributors, SRTM | &copy; OpenTopoMap",
    saturation: -0.2,
  }),
};

export function getMapStyle(key: MapStyleKey | undefined | null): MapStyleSpec {
  return MAP_STYLES[key ?? "default"] ?? MAP_STYLES.default;
}
