// Sol's Hands permission rail for gap_planner's paid calls (flag hands.consumers, default OFF).
//
// The TypeScript twin of hands/consumer.py. Before a paid API is called, ask Sol core whether this
// exact request may spend:
//
//   const ok = await permitPaidTool("web_search", "tavily_search",
//     { purpose: "gap_planner research: hostels in Rio", requester: "apps/gap_planner/research" });
//   if (!ok.allowed) return honestGap(ok.note);   // nothing was spent
//
// Off (the default): allowed, after reading only the local flags file, so every caller behaves exactly as
// before. On: one loopback request to Sol core (POST /v1/hands/permit, producer token). Core spends a yes
// the owner gave for exactly this requester and purpose, or his standing yes for the tool; otherwise it asks
// him once (a Gate spend act for one use) and this call does not spend. If core can't be asked (down, no
// token, not loopback, a bad answer) the paid tool is not used: nothing is spent on a guess.
//
// Same files and rules as the Python side (solcore/flags.py, solcore/paths.py, solcore/client.py):
//   <data>/flags.json   only a literal JSON true turns a flag on; SOL_FLAGS_OFF=1 turns every flag off
//   <data>/core.token   the producer token
//   <data> is $SOL_DATA_DIR (required); core is $SOL_CORE_URL (loopback http only) or
//   http://127.0.0.1:$SOL_CORE_PORT (default 7840).

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const HANDS_FLAG = "hands.consumers";
const PERMIT_PATH = "/v1/hands/permit";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

export interface HandsPermit {
  allowed: boolean;
  route: "legacy" | "core" | "refused";
  note: string;
  askId?: string;
  actId?: string;
}

type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface HandsDeps {
  env?: Env;
  readText?: (path: string) => string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

function readText(path: string): string {
  return readFileSync(path, "utf-8");
}

function dataDir(env: Env): string {
  const raw = (env.SOL_DATA_DIR || "").trim();
  // p1-apps: SOL_DATA_DIR is the NEW core data the guard sets (absolute, checked by the switch against OLD
  // roots); never the OLD core data dir. Kept import-free for the Hands rail's sandboxed test.
  if (!raw.startsWith("/")) throw new Error("SOL_DATA_DIR is not bound for the NEW release");
  return raw;
}

export function handsConsumersOn(deps: HandsDeps = {}): boolean {
  const env = deps.env ?? process.env;
  if (["1", "true", "yes", "on"].includes((env.SOL_FLAGS_OFF || "").trim().toLowerCase())) return false;
  try {
    const doc = JSON.parse((deps.readText ?? readText)(join(dataDir(env), "flags.json")));
    return Boolean(doc && typeof doc === "object" && doc.flags && doc.flags[HANDS_FLAG] === true);
  } catch {
    return false; // no file, unreadable, not JSON: every flag reads OFF
  }
}

function coreBase(env: Env): string | null {
  const port = (env.SOL_CORE_PORT || "").trim() || "7840";
  const raw = (env.SOL_CORE_URL || "").trim() || `http://127.0.0.1:${port}`;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname) || !url.port) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

export async function permitPaidTool(
  capability: string,
  tool: string,
  request: { purpose: string; requester: string; urgent?: boolean },
  deps: HandsDeps = {},
): Promise<HandsPermit> {
  if (!handsConsumersOn(deps)) return { allowed: true, route: "legacy", note: "" };
  const env = deps.env ?? process.env;
  const refused = (why: string): HandsPermit => ({
    allowed: false,
    route: "refused",
    note: `couldn't check with Sol core (${why}), so the paid tool ${tool} was not used and nothing was spent`,
  });
  const base = coreBase(env);
  if (!base) return refused("its address is not a loopback URL");
  let token = "";
  try {
    token = (deps.readText ?? readText)(join(dataDir(env), "core.token")).trim();
  } catch {
    token = "";
  }
  if (!token) return refused("no producer token");
  const purpose = String(request.purpose || "").split(/\s+/).filter(Boolean).join(" ").slice(0, 500) || tool;
  try {
    const answer = await (deps.fetchImpl ?? (fetch as unknown as FetchLike))(`${base}${PERMIT_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ capability, tool, purpose, requester: request.requester, urgent: Boolean(request.urgent) }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
    });
    const data = (await answer.json().catch(() => null)) as Record<string, any> | null;
    if (answer.status < 200 || answer.status >= 300 || !data || data.ok !== true || typeof data.allowed !== "boolean") {
      return refused(`HTTP ${answer.status}`);
    }
    if (data.allowed) return { allowed: true, route: "core", note: String(data.note || "") };
    const act = data.act && typeof data.act === "object" ? data.act : null;
    let note = String(data.note || `the registry refused ${tool}`);
    if (act && act.ask_id) note += `; asked the owner for one use (ask ${act.ask_id}): nothing was spent`;
    return { allowed: false, route: "refused", note, askId: act?.ask_id, actId: act?.id };
  } catch (error) {
    return refused((error as Error)?.name || "no answer");
  }
}
