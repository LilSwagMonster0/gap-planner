import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getPhotoBundle, type PhotoPoi } from "@/lib/photos";

// Bulk POI photos for the entire leg — used by the Photo Wall overlay.
// Aggregates across the country leg + every sub-city, dedupes by name,
// caps at 80 photos, returns each one tagged with the source location.
export async function GET(_req: Request, ctx: { params: Promise<{ legId: string }> }) {
  const { legId } = await ctx.params;
  const leg = await prisma.location.findUnique({
    where: { id: legId },
    include: { children: { where: { status: { not: "DROPPED" } }, orderBy: { orderIndex: "asc" } } },
  });
  if (!leg) return NextResponse.json({ error: "leg not found" }, { status: 404 });

  const targets = [
    { id: leg.id, name: leg.name, countryCode: leg.countryCode, lat: leg.lat, lng: leg.lng, isCountry: true },
    ...leg.children.map((c) => ({ id: c.id, name: c.name, countryCode: c.countryCode, lat: c.lat, lng: c.lng, isCountry: false })),
  ];

  const bundles = await Promise.all(
    targets.map(async (t) => {
      try {
        const b = await getPhotoBundle(t);
        return { target: t, bundle: b };
      } catch {
        return { target: t, bundle: { hero: null, pois: [] } };
      }
    }),
  );

  const seen = new Set<string>();
  const photos: Array<{
    name: string; locationId: string; locationName: string; isCountry: boolean;
    lat: number; lng: number; url: string; thumbUrl: string;
    summary: string | null; pageUrl: string;
  }> = [];

  for (const { target, bundle } of bundles) {
    // Hero first (one per location)
    if (bundle.hero?.url && !seen.has(bundle.hero.url)) {
      seen.add(bundle.hero.url);
      photos.push({
        name: target.name,
        locationId: target.id,
        locationName: target.name,
        isCountry: target.isCountry,
        lat: target.lat,
        lng: target.lng,
        url: bundle.hero.url,
        thumbUrl: bundle.hero.thumbUrl || bundle.hero.url,
        summary: bundle.hero.caption,
        pageUrl: bundle.hero.pageUrl,
      });
    }
    for (const p of bundle.pois as PhotoPoi[]) {
      if (seen.has(p.url)) continue;
      seen.add(p.url);
      photos.push({
        name: p.name,
        locationId: target.id,
        locationName: target.name,
        isCountry: false,
        lat: p.lat,
        lng: p.lng,
        url: p.url,
        thumbUrl: p.thumbUrl,
        summary: p.summary,
        pageUrl: p.pageUrl,
      });
      if (photos.length >= 80) break;
    }
    if (photos.length >= 80) break;
  }

  return NextResponse.json({
    photos,
    locations: targets.map((t) => ({ id: t.id, name: t.name, isCountry: t.isCountry })),
  });
}
