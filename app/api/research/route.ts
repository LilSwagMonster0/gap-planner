import { NextResponse } from "next/server";
import { researchOptions, PickKind, DateRange } from "@/lib/research";
import { synthesizeOptions } from "@/lib/research-synthesis";
import { prisma } from "@/lib/db";
import { withApiErrors } from "@/lib/api-errors";

export const runtime = "nodejs";
export const maxDuration = 240;

const KINDS: PickKind[] = ["STAY", "TRANSIT", "FOOD", "ACTIVITY"];

export const POST = withApiErrors(async (req: Request) => {
  const body = await req.json().catch(() => ({}));
  const kind = body.kind as PickKind;
  const legId = (body.legId || "").trim() || null;
  const cityId = (body.cityId || body.locationId || "").trim() || null;
  const userQuery = (body.query || "").toString().trim();
  const datesIn: DateRange | undefined = body.dates && (body.dates.start || body.dates.end)
    ? { start: body.dates.start || undefined, end: body.dates.end || undefined }
    : undefined;

  if (!KINDS.includes(kind)) {
    return NextResponse.json(
      { error: "kind must be one of: STAY, TRANSIT, FOOD, ACTIVITY", got: kind },
      { status: 400 },
    );
  }
  // Reject calls with no scope AND no query — those return generic SERP
  // results for the user's category that have nothing to do with their trip.
  if (!cityId && !legId && !userQuery) {
    return NextResponse.json(
      { error: "Must provide at least one of: legId, cityId, or query" },
      { status: 400 },
    );
  }

  let locationName = "";
  let resolvedDates: DateRange | undefined = datesIn;
  let resolvedLocationId: string | null = null;

  // Prefer the city if both given. City inherits leg dates if the city has none.
  if (cityId) {
    const city = await prisma.location.findUnique({
      where: { id: cityId },
      include: { parent: true },
    });
    if (!city) {
      return NextResponse.json({ error: "cityId not found", got: cityId }, { status: 404 });
    }
    resolvedLocationId = city.id;
    locationName = city.parent ? `${city.name}, ${city.parent.name}` : city.name;
    if (!resolvedDates) {
      const cityStart = city.arrivalDate ?? city.parent?.arrivalDate ?? null;
      const cityEnd = city.departureDate ?? city.parent?.departureDate ?? null;
      if (cityStart || cityEnd) {
        resolvedDates = {
          start: cityStart ? new Date(cityStart).toISOString().slice(0, 10) : undefined,
          end: cityEnd ? new Date(cityEnd).toISOString().slice(0, 10) : undefined,
        };
      }
    }
  } else if (legId) {
    const leg = await prisma.location.findUnique({ where: { id: legId } });
    if (!leg) {
      return NextResponse.json({ error: "legId not found", got: legId }, { status: 404 });
    }
    resolvedLocationId = leg.id;
    locationName = leg.name;
    if (!resolvedDates && (leg.arrivalDate || leg.departureDate)) {
      resolvedDates = {
        start: leg.arrivalDate ? new Date(leg.arrivalDate).toISOString().slice(0, 10) : undefined,
        end: leg.departureDate ? new Date(leg.departureDate).toISOString().slice(0, 10) : undefined,
      };
    }
  }

  const skipSynthesis = body.synthesize === false;

  const { options: rawOptions, note, query, extractedTexts } = await researchOptions({
    kind,
    locationName,
    userQuery,
    dates: resolvedDates,
  });

  let options = rawOptions;
  let synthesisNote: string | null = null;
  let synthesisMs: number | null = null;
  if (!skipSynthesis && rawOptions.length) {
    const syn = await synthesizeOptions({
      kind,
      locationName,
      dates: resolvedDates,
      userQuery,
      candidates: rawOptions,
      extractedTexts,
    });
    if (syn.options) {
      options = syn.options;
    }
    synthesisNote = syn.note;
    synthesisMs = syn.ms;
  }

  return NextResponse.json({
    options,
    note,
    synthesisNote,
    synthesisMs,
    synthesized: !skipSynthesis && options !== rawOptions,
    locationName,
    locationId: resolvedLocationId,
    kind,
    dates: resolvedDates ?? null,
    query,
  });
});
