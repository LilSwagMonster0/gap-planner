import { NextResponse } from "next/server";
import { startTour } from "@/lib/tour-runner";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const sessionId = body.sessionId as string | undefined;
  const legId = body.legId as string | undefined;
  const preserveCursor = !!body.preserveCursor;
  if (!sessionId || !legId) {
    return NextResponse.json({ error: "sessionId + legId required" }, { status: 400 });
  }
  const r = await startTour({ sessionId, legId, preserveCursor });
  if ("error" in r) return NextResponse.json(r, { status: 400 });
  return NextResponse.json(r);
}
