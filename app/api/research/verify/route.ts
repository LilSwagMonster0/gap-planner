import { NextResponse } from "next/server";
import { verifyAvailability } from "@/lib/research-verify";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const url = (body.url || "").toString();
  const guests = body.guests ? Math.max(1, Math.min(8, Number(body.guests))) : 1;
  const dates = body.dates && (body.dates.start || body.dates.end)
    ? { start: body.dates.start || undefined, end: body.dates.end || undefined }
    : undefined;

  if (!url || !/^https?:\/\//.test(url)) {
    return NextResponse.json({ error: "valid url required" }, { status: 400 });
  }

  try {
    const result = await verifyAvailability({ url, dates, guests });
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json(
      { error: String(e?.message || e), available: null, prices: [], blocked: false },
      { status: 500 },
    );
  }
}
