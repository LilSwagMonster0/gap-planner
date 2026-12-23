// In-memory cache for photo bundles. Wikipedia API is slow (~1-3s) and the
// data rarely changes, so we cache by (name, lat, lng, isCountry) for an hour.
// Bounded to ~200 entries so the process doesn't grow indefinitely.
type CachedBundle = { value: any; expiresAt: number };
declare global {
  // eslint-disable-next-line no-var
  var __photoCache: Map<string, CachedBundle> | undefined;
}
const photoCache: Map<string, CachedBundle> = global.__photoCache ?? new Map();
if (process.env.NODE_ENV !== "production") global.__photoCache = photoCache;
const PHOTO_TTL_MS = 60 * 60 * 1000;
// Bump this when the lookup heuristics change — invalidates all entries
// cached under previous logic so user doesn't keep seeing wrong images.
const PHOTO_CACHE_VERSION = "v2-coord";

export function getCachedPhoto(key: string): any | null {
  const e = photoCache.get(key);
  if (!e) return null;
  if (e.expiresAt < Date.now()) { photoCache.delete(key); return null; }
  return e.value;
}
export function setCachedPhoto(key: string, value: any): void {
  if (photoCache.size > 200) {
    // Drop the oldest 50 entries.
    const keys = [...photoCache.keys()].slice(0, 50);
    for (const k of keys) photoCache.delete(k);
  }
  photoCache.set(key, { value, expiresAt: Date.now() + PHOTO_TTL_MS });
}

// Photo lookup for the Deep-Dive tour.
//
// Wikipedia Commons via the MediaWiki API:
//   - hero photo for a place: REST `page/summary/<title>` returns
//     {originalimage, thumbnail, extract}
//   - nearby points-of-interest: action=query with generator=geosearch +
//     prop=pageimages|extracts returns pages within a radius of (lat,lng)
//     with their lead image and a short extract.
//
// Free, no API key. Used by the tour_focus Compass tool.

export interface HeroPhoto {
  url: string;
  thumbUrl: string | null;
  caption: string | null;
  source: "wikipedia";
  pageTitle: string;
  pageUrl: string;
}

export interface PhotoPoi {
  name: string;
  lat: number;
  lng: number;
  url: string;
  thumbUrl: string;
  summary: string | null;
  pageUrl: string;
  distanceM: number;
}

export interface PhotoBundle {
  hero: HeroPhoto | null;
  pois: PhotoPoi[];
}

const WIKI_API = "https://en.wikipedia.org/w/api.php";
const WIKI_REST = "https://en.wikipedia.org/api/rest_v1";

async function fetchJSON(url: string, timeoutMs = 4000): Promise<any | null> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(url, {
      headers: { "User-Agent": process.env.NOMINATIM_CONTACT || "gap-planner/1.0" },
      signal: ac.signal,
    });
    clearTimeout(t);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function findBestTitle(query: string): Promise<string | null> {
  // Wikipedia OpenSearch — quick fuzzy lookup, top result is usually right.
  const url = `${WIKI_API}?action=opensearch&search=${encodeURIComponent(query)}&limit=1&namespace=0&format=json`;
  const j = await fetchJSON(url);
  if (!j || !Array.isArray(j) || !j[1] || j[1].length === 0) return null;
  return j[1][0] as string;
}

// Reject results that are obviously the wrong kind of image for a place
// hero. Country-flag SVGs are the most common contaminant; coats of arms,
// generic camera/lens stock photos, and pure SVG icons round out the list.
function isFlagImage(url: string | undefined): boolean {
  if (!url) return false;
  return /\/Flag[_-]of[_-]|\bFlag_of_|\bflag_of_/i.test(url);
}
function isJunkImage(url: string | undefined): boolean {
  if (!url) return false;
  if (isFlagImage(url)) return true;
  if (/Coat[_-]of[_-]arms/i.test(url)) return true;
  if (/Camera[_-]?lens|Camera[_-]back|Lens[_-]/i.test(url)) return true;
  if (/Stock[_-]photo|Generic[_-]icon|Wikimedia[_-]Foundation/i.test(url)) return true;
  // SVGs are mostly logos/diagrams; rarely the photo of a place we want.
  if (/\.svg(\?|$)/i.test(url)) return true;
  return false;
}

async function summary(title: string): Promise<HeroPhoto | null> {
  const url = `${WIKI_REST}/page/summary/${encodeURIComponent(title.replace(/\s+/g, "_"))}?redirect=true`;
  const j = await fetchJSON(url);
  if (!j || j.type === "disambiguation") return null;
  const original = j.originalimage?.source as string | undefined;
  const thumb = j.thumbnail?.source as string | undefined;
  if (!original && !thumb) return null;
  if (isJunkImage(original) || isJunkImage(thumb)) return null;
  return {
    url: original || thumb!,
    thumbUrl: thumb || original || null,
    caption: j.description || j.extract || null,
    source: "wikipedia",
    pageTitle: j.title,
    pageUrl: j.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
  };
}

// Coord-based hero lookup. Far more reliable than name-based search for
// short/ambiguous names like "STM" or "JFK" which OpenSearch happily
// resolves to bands, abbreviations, or random other meanings. Wikipedia's
// geosearch returns pages spatially near (lat, lng); the closest hits
// with a usable image win.
async function heroFromCoords(lat: number, lng: number, radiusM = 3000): Promise<HeroPhoto | null> {
  // Resolve nearest pages including pageimages + extracts in one call.
  const url =
    `${WIKI_API}?action=query&format=json&origin=*` +
    `&generator=geosearch&ggscoord=${lat}|${lng}&ggsradius=${radiusM}&ggslimit=8` +
    `&prop=pageimages|extracts|info` +
    `&piprop=original|thumbnail&pithumbsize=600` +
    `&exintro=1&explaintext=1&exchars=240` +
    `&inprop=url`;
  const j = await fetchJSON(url, 5000);
  const pages = j?.query?.pages;
  if (!pages) return null;
  // Sort by index (the API's relevance ranking from geosearch generator).
  const list = Object.values(pages) as any[];
  list.sort((a, b) => (a.index ?? 999) - (b.index ?? 999));
  for (const p of list) {
    const orig = p.original?.source as string | undefined;
    const thumb = p.thumbnail?.source as string | undefined;
    if (!orig && !thumb) continue;
    if (isJunkImage(orig) || isJunkImage(thumb)) continue;
    return {
      url: orig || thumb!,
      thumbUrl: thumb || orig || null,
      caption: p.extract || p.description || null,
      source: "wikipedia",
      pageTitle: p.title,
      pageUrl: p.fullurl || `https://en.wikipedia.org/?curid=${p.pageid}`,
    };
  }
  return null;
}

// Wikimedia Commons image search. Used to (a) recover a hero when Wikipedia
// has no page for the sub-location, and (b) populate the POI strip with extra
// photos of the location itself when nearby-page results are thin.
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";

async function searchCommonsImages(
  query: string, limit = 12,
): Promise<Array<{ title: string; url: string; thumbUrl: string; pageUrl: string }>> {
  const url =
    `${COMMONS_API}?action=query&format=json&origin=*` +
    `&generator=search&gsrsearch=${encodeURIComponent(query + " filetype:bitmap")}` +
    `&gsrnamespace=6&gsrlimit=${limit}` +
    `&prop=imageinfo&iiprop=url|mime&iiurlwidth=800`;
  const j = await fetchJSON(url, 6000);
  const pages = j?.query?.pages;
  if (!pages) return [];
  const out: Array<{ title: string; url: string; thumbUrl: string; pageUrl: string }> = [];
  for (const k of Object.keys(pages)) {
    const p = pages[k];
    const ii = p.imageinfo?.[0];
    if (!ii) continue;
    const mime = ii.mime as string | undefined;
    if (mime && !/^image\/(jpeg|png|webp)$/.test(mime)) continue;
    const full = ii.url as string;
    const thumb = (ii.thumburl as string) || full;
    if (isJunkImage(full) || isJunkImage(thumb)) continue;
    out.push({
      title: p.title,
      url: full,
      thumbUrl: thumb,
      pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
    });
  }
  return out;
}

// Heuristic: short queries that don't share any meaningful token with the
// resolved title are almost always disambig-jacking. "STM" → "STM (band)" is
// the canonical case — the resolved title contains "STM" but for a totally
// different concept; even worse is "STM" → "Society of Thoracic Surgeons"
// where there's no token overlap at all. We do a case-insensitive substring
// check; if the query is ≤6 chars and isn't a substring of the title,
// reject and fall through to coords/Commons.
function looksLikeWrongDisambiguation(query: string, title: string): boolean {
  const q = query.trim();
  if (q.length > 6) return false; // long queries are usually unambiguous
  const t = title.toLowerCase();
  // Allow if the (single token) query is found in the title as a whole word.
  const re = new RegExp(`\\b${q.toLowerCase().replace(/[^a-z0-9]/g, "")}\\b`, "i");
  return !re.test(t);
}

export async function getHero(
  query: string,
  fallbackQueries: string[] = [],
  coords?: { lat: number; lng: number; radiusM?: number },
): Promise<HeroPhoto | null> {
  // Coord-based first. Massively more reliable for sub-locations with short
  // or ambiguous names ("STM", "JFK", "rio"); the airport's actual Wikipedia
  // page sits within 1–3 km of the airport's coords, while OpenSearch on the
  // bare name returns disambig garbage.
  if (coords) {
    const byCoord = await heroFromCoords(coords.lat, coords.lng, coords.radiusM ?? 3000);
    if (byCoord) return byCoord;
  }
  // Try direct title, then OpenSearch-resolved, then fallbacks. But ONLY
  // accept a name-based result if it doesn't look like an obviously wrong
  // disambiguation (e.g., short query "STM" returning "STM (band)").
  const direct = await summary(query);
  if (direct && !looksLikeWrongDisambiguation(query, direct.pageTitle)) return direct;
  const resolved = await findBestTitle(query);
  if (resolved && resolved !== query) {
    const r = await summary(resolved);
    if (r && !looksLikeWrongDisambiguation(query, r.pageTitle)) return r;
  }
  for (const q of fallbackQueries) {
    const direct2 = await summary(q);
    if (direct2) return direct2;
    const resolved2 = await findBestTitle(q);
    if (resolved2) {
      const r2 = await summary(resolved2);
      if (r2) return r2;
    }
  }
  return null;
}

function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export async function getNearbyPois(
  lat: number, lng: number, opts: { radiusM?: number; limit?: number; minLandmarkScore?: number } = {},
): Promise<PhotoPoi[]> {
  const radius = Math.min(10_000, Math.max(500, opts.radiusM ?? 8_000));
  const limit = Math.min(50, Math.max(5, opts.limit ?? 25));
  // generator=geosearch + prop=pageimages|extracts|coordinates in one call.
  const url =
    `${WIKI_API}?action=query&format=json&origin=*` +
    `&generator=geosearch&ggscoord=${lat}|${lng}&ggsradius=${radius}&ggslimit=${limit}` +
    `&prop=pageimages|extracts|coordinates|info` +
    `&piprop=original|thumbnail&pithumbsize=600` +
    `&exintro=1&explaintext=1&exchars=240` +
    `&inprop=url`;
  const j = await fetchJSON(url, 6000);
  const pages = j?.query?.pages;
  if (!pages) return [];
  const list: PhotoPoi[] = [];
  for (const k of Object.keys(pages)) {
    const p = pages[k];
    const orig = p.original?.source as string | undefined;
    const thumb = p.thumbnail?.source as string | undefined;
    if (!orig && !thumb) continue;
    const coords = p.coordinates?.[0];
    if (!coords) continue;
    list.push({
      name: p.title,
      lat: coords.lat,
      lng: coords.lon,
      url: orig || thumb!,
      thumbUrl: thumb || orig!,
      summary: p.extract || null,
      pageUrl: p.fullurl || `https://en.wikipedia.org/?curid=${p.pageid}`,
      distanceM: haversineM({ lat, lng }, { lat: coords.lat, lng: coords.lon }),
    });
  }
  // Sort by distance, prefer those with extracts (richer info), and dedupe.
  list.sort((a, b) => a.distanceM - b.distanceM);
  // Filter out generic articles (e.g. "List of …", "Geography of …") — they
  // tend to be uninteresting overview pages, not specific spots.
  const filtered = list.filter((p) => !/^(List|Geography|History|Outline|Index)\s/i.test(p.name));
  return filtered;
}

export async function getPhotoBundle(opts: {
  name: string;
  countryCode: string;
  lat: number;
  lng: number;
  isCountry: boolean;
}): Promise<PhotoBundle> {
  const cacheKey = `${PHOTO_CACHE_VERSION}|${opts.name}|${opts.lat.toFixed(3)}|${opts.lng.toFixed(3)}|${opts.isCountry ? "c" : "s"}`;
  const cached = getCachedPhoto(cacheKey);
  if (cached) return cached;

  const fullCountry = COUNTRY_NAMES[opts.countryCode] || opts.countryCode;
  // Important: do NOT fall back to the bare country name — that resolves to
  // the country's Wikipedia page whose lead image is the flag, which the owner
  // does not want as the hero for a sub-location. For countries themselves,
  // include the country name as a fallback (it's the right hero in that case),
  // but flag-detection in summary() will still reject pure-flag heroes.
  const fallbacks = opts.isCountry
    ? [fullCountry, `${opts.name} (country)`]
    : [`${opts.name}, ${fullCountry}`, `${opts.name} (${fullCountry})`];

  const [heroWiki, geoPois] = await Promise.all([
    // For sub-locations (cities/airports/landmarks) we have precise coords —
    // pass them so the hero lookup can geosearch directly and skip the
    // name-based disambig minefield. Country lookups stay name-based
    // (the country centroid often sits in unpopulated terrain with no
    // useful Wikipedia hits via geosearch).
    getHero(opts.name, fallbacks, opts.isCountry ? undefined : { lat: opts.lat, lng: opts.lng, radiusM: 4000 }),
    // Limit at fetch — downstream slice(0, 12) was throwing away 60% of the
    // network payload + JSON.parse work before perf audit caught it.
    getNearbyPois(opts.lat, opts.lng, {
      radiusM: opts.isCountry ? 10_000 : 8_000,
      limit: opts.isCountry ? 14 : 14,
    }),
  ]);

  // Last-resort hero: if Wikipedia gave us nothing usable, try a tightly-
  // scoped Commons query. Bracket-quote the name so multi-word matches
  // beat the loose substring noise ("STM" in random unrelated files).
  // Also: only do this if the place name is reasonably specific (≥4 chars
  // when stripped of code-like fragments). Short codes like "STM" don't
  // earn a Commons fallback — they'd just pull garbage.
  let hero: HeroPhoto | null = heroWiki;
  if (!hero) {
    const cleanName = opts.name.replace(/\([^)]*\)/g, "").trim();
    if (cleanName.length >= 4) {
      const commonsQuery = opts.isCountry
        ? `"${cleanName}" landscape`
        : `"${cleanName}" "${fullCountry}"`;
      const commonsImgs = await searchCommonsImages(commonsQuery, 6);
      if (commonsImgs.length > 0) {
        const first = commonsImgs[0];
        hero = {
          url: first.url,
          thumbUrl: first.thumbUrl,
          caption: cleanName,
          source: "wikipedia",
          pageTitle: first.title,
          pageUrl: first.pageUrl,
        };
      }
    }
  }

  // POI strip = nearby Wikipedia pages with their own coords + photos.
  // We deliberately do NOT include Commons keyword-search results: they're
  // matched by string overlap, not geography, so a "STM" airport pulls in
  // random German trucking-equipment photos. Geosearch is the only signal
  // worth trusting here.
  const pois = geoPois;
  const out = { hero, pois };
  setCachedPhoto(cacheKey, out);
  return out;
}

// Minimal ISO-3166 → name lookup for the countries the owner's gap year touches.
// Avoids a full polyfill; extend as needed.
const COUNTRY_NAMES: Record<string, string> = {
  BR: "Brazil",
  AR: "Argentina",
  CL: "Chile",
  PE: "Peru",
  BO: "Bolivia",
  CO: "Colombia",
  MA: "Morocco",
  EG: "Egypt",
  TH: "Thailand",
  VN: "Vietnam",
  KH: "Cambodia",
  LA: "Laos",
  MY: "Malaysia",
  SG: "Singapore",
  ID: "Indonesia",
  PH: "Philippines",
  AU: "Australia",
  NZ: "New Zealand",
  JP: "Japan",
  KR: "South Korea",
  TW: "Taiwan",
  CN: "China",
  IN: "India",
  NP: "Nepal",
  TR: "Turkey",
  GR: "Greece",
  IT: "Italy",
  FR: "France",
  ES: "Spain",
  PT: "Portugal",
  DE: "Germany",
  NL: "Netherlands",
  GB: "United Kingdom",
  IE: "Ireland",
  US: "United States",
  CA: "Canada",
  MX: "Mexico",
  CR: "Costa Rica",
  PA: "Panama",
  EC: "Ecuador",
};
