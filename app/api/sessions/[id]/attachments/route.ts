import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import { prisma } from "@/lib/db";
import { getActiveTrip, getTripContext } from "@/lib/active-trip";
import {
  MAX_BYTES,
  mimeAllowed,
  sanitizeFilename,
  attachmentDiskPath,
  ensureSessionUploadDir,
} from "@/lib/attachments";
import { OWNER_EMAIL } from "@/lib/owner";

type Ctx = { params: Promise<{ id: string }> };

async function loadOwnSession(sessionId: string) {
  const trip = await getActiveTrip();
  const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
  if (!session) return { error: NextResponse.json({ error: "session not found" }, { status: 404 }) };
  if (session.tripId && session.tripId !== trip.id) {
    return { error: NextResponse.json({ error: "out of scope" }, { status: 403 }) };
  }
  return { session };
}

// GET — list attachments on this session.
export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const own = await loadOwnSession(id);
  if (own.error) return own.error;
  const rows = await prisma.attachment.findMany({
    where: { sessionId: id },
    orderBy: { uploadedAt: "asc" },
    select: {
      id: true, sessionId: true, filename: true, mimeType: true,
      sizeBytes: true, uploadedBy: true, uploadedAt: true,
    },
  });
  return NextResponse.json({ attachments: rows });
}

// POST — multipart upload. Body: FormData with field "file".
// Caller's identity (owner or member email) is stamped on the row for
// "who attached this" display.
export async function POST(req: Request, { params }: Ctx) {
  const { id } = await params;
  const own = await loadOwnSession(id);
  if (own.error) return own.error;

  const ctx = await getTripContext();
  const uploadedBy = ctx.isMember && ctx.memberEmail ? ctx.memberEmail : OWNER_EMAIL;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "expected multipart/form-data" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "'file' field is required" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: `file too large (max ${MAX_BYTES} bytes)` }, { status: 413 });
  }
  if (!mimeAllowed(file.type)) {
    return NextResponse.json(
      { error: `mime '${file.type}' not allowed. Use PDF, PNG/JPG/HEIC images, plain text, markdown, CSV, or JSON.` },
      { status: 415 },
    );
  }

  const sanitized = sanitizeFilename(file.name);
  const row = await prisma.attachment.create({
    data: {
      sessionId: id,
      filename: sanitized,
      mimeType: file.type,
      sizeBytes: file.size,
      uploadedBy,
      // Placeholder — we update with the real path after we know the row id.
      storagePath: "",
    },
  });

  const diskPath = attachmentDiskPath(id, row.id, sanitized);
  try {
    await ensureSessionUploadDir(id);
    const buf = Buffer.from(await file.arrayBuffer());
    await fs.writeFile(diskPath, buf);
    const updated = await prisma.attachment.update({
      where: { id: row.id },
      data: { storagePath: diskPath },
      select: {
        id: true, sessionId: true, filename: true, mimeType: true,
        sizeBytes: true, uploadedBy: true, uploadedAt: true,
      },
    });
    return NextResponse.json({ attachment: updated }, { status: 201 });
  } catch (e) {
    // Roll back the orphan DB row if write failed.
    await prisma.attachment.delete({ where: { id: row.id } }).catch(() => {});
    return NextResponse.json(
      { error: `failed to write file: ${(e as Error).message}` },
      { status: 500 },
    );
  }
}
