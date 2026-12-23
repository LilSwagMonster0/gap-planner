// Shared builder for the tour_focus payload.
// Used by:
//   - the Compass tool_focus tool (AI-driven walkthrough, includes narration)
//   - the /api/tour-focus/[id] endpoint (user-driven click on a pin or rail)
//
// Same shape, so the leg page UI doesn't care which path produced it.

import { prisma } from "@/lib/db";
import { getPhotoBundle, getHero, type PhotoPoi } from "@/lib/photos";

export interface TourFocusResult {
  kind: "tour_focus";
  location: any;
  narration: string | null;
  hero: any;
  pois: any[];
  zoom: number;
  tasks: Array<{ id: string; title: string; category: string; priority: string; status: string }>;
  subLocationIds: string[];
}

export async function buildTourFocus(
  locationId: string,
  opts: { narration?: string | null; zoom?: number } = {},
): Promise<TourFocusResult | { error: string }> {
  const loc = await prisma.location.findUnique({
    where: { id: locationId },
    include: { children: true, parent: true },
  });
  if (!loc) return { error: "location not found" };

  const isCountry = !loc.parentId;
  const defaultZoom = isCountry ? 4.2 : 10;

  const [tasks, photos] = await Promise.all([
    prisma.task.findMany({
      where: { locationId: loc.id, status: { not: "DONE" } },
      orderBy: [{ priority: "asc" }, { createdAt: "asc" }],
    }),
    getPhotoBundle({
      name: loc.name,
      countryCode: loc.countryCode,
      lat: loc.lat,
      lng: loc.lng,
      isCountry,
    }),
  ]);

  // Country focus: a Wikipedia geosearch around the country centroid is
  // usually empty. Surface the child cities themselves as POIs so the
  // country card has a photo strip of "the cities you'll hit."
  let pois = photos.pois;
  if (isCountry && loc.children.length > 0) {
    const childPois = await Promise.all(
      loc.children
        .filter((c) => c.status !== "DROPPED")
        .map(async (c): Promise<PhotoPoi | null> => {
          // Pass coords so the lookup is anchored to the actual city, not
          // whatever Wikipedia OpenSearch happens to return for the name.
          const hero = await getHero(
            c.name,
            [`${c.name}, ${loc.name}`],
            { lat: c.lat, lng: c.lng, radiusM: 4000 },
          );
          if (!hero) return null;
          return {
            name: c.name,
            lat: c.lat,
            lng: c.lng,
            url: hero.url,
            thumbUrl: hero.thumbUrl || hero.url,
            summary: hero.caption,
            pageUrl: hero.pageUrl,
            distanceM: 0,
          };
        }),
    );
    const valid = childPois.filter((c): c is PhotoPoi => !!c);
    // Country POI strip: the cities themselves first, then any geosearch hits.
    pois = [...valid, ...pois];
    // Country hero: a Wikipedia lookup on the bare country name often returns
    // a flag, an old map, or a colonial-era painting — muted and offputting.
    // A real photo of the first stop on the itinerary is far more compelling,
    // so prefer it and keep the name-based hero only as a fallback.
    if (valid.length > 0 && valid[0].url) {
      const c0 = valid[0];
      photos.hero = {
        url: c0.url,
        thumbUrl: c0.thumbUrl || c0.url,
        caption: c0.summary,
        source: "wikipedia",
        pageTitle: c0.name,
        pageUrl: c0.pageUrl,
      };
    }
  }

  return {
    kind: "tour_focus",
    location: {
      id: loc.id,
      name: loc.name,
      countryCode: loc.countryCode,
      parentId: loc.parentId,
      parentName: loc.parent?.name ?? null,
      lat: loc.lat,
      lng: loc.lng,
      arrivalDate: loc.arrivalDate,
      departureDate: loc.departureDate,
      status: loc.status,
      description: loc.description,
      visaNote: loc.visaNote,
      weatherSummary: loc.weatherSummary,
      foodCostNote: loc.foodCostNote,
      riskBrief: (loc as any).riskBrief ?? null,
      predictedLodgingUsdPerNight: (loc as any).predictedLodgingUsdPerNight ?? null,
      predictedDailyUsd: (loc as any).predictedDailyUsd ?? null,
    },
    narration: opts.narration ?? null,
    hero: photos.hero,
    pois: pois.slice(0, 20),
    zoom: opts.zoom ?? defaultZoom,
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, category: t.category, priority: t.priority, status: t.status })),
    subLocationIds: loc.children.map((c) => c.id),
  };
}
