/**
 * Path & capability resolution for the Gap Year Planner.
 *
 * Everything the app reads or writes at runtime resolves here, from
 * environment variables with safe local defaults, so the app runs from a
 * plain `git clone` with nothing but a `.env`:
 *
 *   DATABASE_URL     SQLite URL Prisma opens (default: file:./prisma/dev.db)
 *   GAP_UPLOADS_DIR  where chat attachments are written (default: ./uploads)
 *   SUPERBRAIN_ROOT  optional — a directory holding agents/personas/*.md and
 *                    brain/kernel.md to override the built-in agent personas.
 *                    Unset (the default) uses the personas compiled into the app.
 *   GAP_PYTHON       optional — python interpreter for the optional Gemini helper
 *   SOL_DATA_DIR     optional — enables the owner-notification / Gmail bridges;
 *                    unset, those bridges report "not connected" and the map,
 *                    tasks and chat tabs all work regardless.
 *
 * No filesystem access happens at import.
 */
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";

type Env = Record<string, string | undefined>;

export class NewBindingError extends Error {}

/** The real account home, used only to expand a leading "~" in a binding. */
export function accountHome(): string {
  try {
    return os.userInfo().homedir;
  } catch {
    return os.homedir();
  }
}

function expand(value: string): string {
  const raw = value.startsWith("~") ? accountHome() + value.slice(1) : value;
  return path.resolve(raw);
}

/** A required path binding. An empty/unset value throws, naming the variable. */
export function requireNew(value: string | undefined, name: string, _env: Env = process.env): string {
  const raw = (value || "").trim();
  if (!raw) throw new NewBindingError(`${name} is not set`);
  return expand(raw);
}

/** The DATABASE_URL Prisma opens. Defaults to the bundled SQLite dev database. */
export function newDatabaseUrl(env: Env = process.env): string {
  return (env.DATABASE_URL || "").trim() || "file:./prisma/dev.db";
}

/**
 * Optional code root holding agent persona files (agents/personas/*.md and
 * brain/kernel.md). Empty string when SUPERBRAIN_ROOT is unset, in which case
 * the app falls back to its compiled-in personas.
 */
export function releaseRoot(env: Env = process.env): string {
  const raw = (env.SUPERBRAIN_ROOT || "").trim();
  return raw ? expand(raw) : "";
}

/**
 * One runtime directory: the named env override if set, else <cwd>/<sub>
 * (e.g. ./uploads for chat attachments).
 */
export function newPath(envName: string, _app: string, sub?: string, env: Env = process.env): string {
  const value = (env[envName] || "").trim();
  if (value) return expand(value);
  return path.join(process.cwd(), sub || _app);
}

/**
 * Owner-notification / Gmail kill switch. Disabled unless SOL_DATA_DIR points
 * at a directory whose keeper/brain_mode.json permits it. Without that
 * directory the owner-email and Gmail bridges simply report "not connected".
 */
export function emailAllowed(env: Env = process.env): boolean {
  const data = (env.SOL_DATA_DIR || "").trim();
  if (!data) return false;
  let raw: string;
  try {
    raw = readFileSync(path.join(expand(data), "keeper", "brain_mode.json"), "utf8");
  } catch (e) {
    // No mode file = allowed (the dir exists but hasn't opted out); any other
    // read error fails closed.
    return (e as NodeJS.ErrnoException)?.code === "ENOENT";
  }
  try {
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return false;
    return doc.mode !== "paused" && doc.apps_email !== "off";
  } catch {
    return false;
  }
}
