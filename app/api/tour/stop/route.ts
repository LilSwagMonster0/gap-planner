import { NextResponse } from "next/server";
import { stopTour } from "@/lib/tour-runner";
import { withApiErrors } from "@/lib/api-errors";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";

export const POST = withApiErrors(async (req: Request) => {
  const body = await req.json().catch(() => ({}));
  const sessionId = body.sessionId as string | undefined;
  if (!sessionId) {
    return NextResponse.json({ error: "sessionId required" }, { status: 400 });
  }
  // Bogus session id was a guaranteed 500 — check existence first.
  const exists = await prisma.chatSession.findUnique({
    where: { id: sessionId },
    select: { id: true },
  });
  if (!exists) {
    return NextResponse.json({ ok: true, sessionExisted: false });
  }
  await stopTour(sessionId);
  return NextResponse.json({ ok: true, sessionExisted: true });
});
