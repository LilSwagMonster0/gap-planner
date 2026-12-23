// Shared attachment helpers. Server-only — uses node:fs.

import path from "node:path";
import fs from "node:fs/promises";
import { newPath } from "./newRoots";

// 25MB per file cap. Cloudflared Quick Tunnels have their own limit (~100MB)
// and the owner's friends will be uploading from phones/laptops over wifi —
// 25 keeps the round-trip snappy without being a hard constraint for trip docs.
export const MAX_BYTES = 25 * 1024 * 1024;

// Files Compass might actually want to read. Anything outside this list is
// rejected at the API layer so we don't accept e.g. macros-bearing
// .docx, executables, or random archives.
const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
  "image/heif",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);

export function mimeAllowed(m: string): boolean {
  return ALLOWED_MIME.has((m || "").toLowerCase());
}

// Replace path-traversal characters and collapse to a safe single-segment
// name. Long filenames are truncated; we keep the extension if present.
export function sanitizeFilename(name: string): string {
  const base = path.basename(name || "file");
  const cleaned = base.replace(/[^\w.\-]+/g, "_").slice(0, 120);
  return cleaned || "file";
}

// Absolute on-disk path for a session's attachment dir: <uploads>/<sessionId>/<id>-<sanitized>.
export function sessionUploadDir(sessionId: string): string {
  // p1-apps: the NEW release is read-only; uploads live in the planner's NEW app state
  // (GAP_UPLOADS_DIR, else ${SOL_APP_STATE}/apps/gap-planner/uploads).
  return path.join(newPath("GAP_UPLOADS_DIR", "gap-planner", "uploads"), sessionId);
}

export function attachmentDiskPath(sessionId: string, id: string, sanitizedName: string): string {
  return path.join(sessionUploadDir(sessionId), `${id}-${sanitizedName}`);
}

export async function ensureSessionUploadDir(sessionId: string): Promise<void> {
  await fs.mkdir(sessionUploadDir(sessionId), { recursive: true });
}
