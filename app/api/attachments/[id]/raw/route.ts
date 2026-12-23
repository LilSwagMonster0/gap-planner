import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

type Ctx = { params: Promise<{ id: string }> };

// Streams the file bytes back. Trip-scoped: only callers on the trip that
// owns the parent session can read. Disposition=inline so PDFs/images render
// in the chat preview; the filename is preserved for "Save as".
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const row = await prisma.attachment.findUnique({
    where: { id },
    include: { session: true },
  });
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });

  const trip = await getActiveTrip();
  if (row.session.tripId && row.session.tripId !== trip.id) {
    return NextResponse.json({ error: "out of scope" }, { status: 403 });
  }

  try {
    const buf = await fs.readFile(row.storagePath);
    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": row.mimeType,
        "Content-Length": String(row.sizeBytes),
        "Content-Disposition": `inline; filename="${row.filename.replace(/"/g, "")}"`,
        "Cache-Control": "private, max-age=60",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: `failed to read file: ${(e as Error).message}` },
      { status: 500 },
    );
  }
}
