import { NextResponse } from "next/server";

// Geocoder. Uses Mapbox if MAPBOX_TOKEN is set, else falls back to
// OpenStreetMap Nominatim (no token, ~1 req/sec rate limit, public usage).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = url.searchParams.get("q");
  if (!q) return NextResponse.json([], { status: 200 });

  const mb = process.env.MAPBOX_TOKEN;
  if (mb) {
    const resp = await fetch(
      `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json?limit=5&access_token=${mb}`,
      { cache: "no-store" }
    );
    if (resp.ok) {
      const data = await resp.json();
      return NextResponse.json(
        (data.features || []).map((f: any) => ({
          name: f.text,
          fullName: f.place_name,
          lat: f.center[1],
          lng: f.center[0],
          countryCode: (f.context || []).find((c: any) => c.id?.startsWith("country"))?.short_code?.toUpperCase() || "",
        }))
      );
    }
  }

  // Nominatim fallback. Public, free, requires User-Agent identification.
  const resp = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=5&addressdetails=1`,
    { cache: "no-store", headers: { "User-Agent": "GapYearPlanner/1.0 (cameron@solis)" } }
  );
  if (!resp.ok) return NextResponse.json([], { status: 200 });
  const data = await resp.json();
  return NextResponse.json(
    data.map((r: any) => ({
      name: r.name || r.display_name?.split(",")[0] || q,
      fullName: r.display_name,
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lon),
      countryCode: (r.address?.country_code || "").toUpperCase(),
    }))
  );
}
