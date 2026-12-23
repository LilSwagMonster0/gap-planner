// Email from the gap planner: one message to the owner through Sol core's Mouth.

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { emailAllowed, requireNew } from "../newRoots";

// p1-apps: nothing here reaches the retired brain API (:8810) or reads its OLD gate
// token. emailOwner hands the message to Sol core's Mouth (POST /v1/outbound, channel email, to
// the owner) when gap.core_email is ON; trip invites to other people wait on the owner's recipient decision.
// Every send first checks the one email switch (the owner's kill switch).
export const CORE_EMAIL_FLAG = "gap.core_email";

function coreFlagOn(data: string): boolean {
  if (["1", "true", "yes", "on"].includes((process.env.SOL_FLAGS_OFF || "").toLowerCase())) return false;
  try {
    return JSON.parse(readFileSync(path.join(data, "flags.json"), "utf8"))?.flags?.[CORE_EMAIL_FLAG] === true;
  } catch {
    return false;
  }
}

async function emailOwnerViaCore(subject: string, body: string): Promise<EmailResult> {
  if (!emailAllowed()) return { ok: false, error: "Email is switched off right now (the owner's kill switch)." };
  let data: string;
  try {
    data = requireNew(process.env.SOL_DATA_DIR, "SOL_DATA_DIR");
  } catch (e) {
    return { ok: false, error: String((e as Error).message) };
  }
  if (!coreFlagOn(data)) return { ok: false, error: "Emailing the owner is not switched on in the new system yet." };
  let token: string;
  try {
    token = readFileSync(path.join(data, "core.token"), "utf8").trim();
  } catch {
    return { ok: false, error: "Sol core is not connected." };
  }
  const base = new URL(process.env.SOL_CORE_URL || `http://127.0.0.1:${process.env.SOL_CORE_PORT || "7840"}`);
  if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) {
    return { ok: false, error: "Sol core address is not loopback." };
  }
  const key = "gap:email:" + createHash("sha256").update(subject + "\0" + body).digest("hex").slice(0, 40);
  const outbound = {
    v: 1, id: "out_gap." + randomUUID().replaceAll("-", ""), channel: "email", recipient: "cameron",
    loudness: "quiet", text: body, subject, idempotency_key: key,
    cause: { kind: "follow_up", ref: "gap_planner.email_cameron" }, class: "follow_up",
    meta: { app: "gap_planner" },
  };
  try {
    const r = await fetch(new URL("/v1/outbound", base), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(outbound),
    });
    const j = (await r.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (!r.ok) return { ok: false, error: `Sol core returned ${r.status}: ${j.error?.message || ""}`.trim() };
    return { ok: true, message_id: j.id || outbound.id };
  } catch (e) {
    return { ok: false, error: `could not reach Sol core: ${(e as Error).message}` };
  }
}

export interface EmailRequest {
  subject: string;
  body: string;
}
export interface EmailResult {
  ok: boolean;
  message_id?: string;
  error?: string;
}

export interface InviteRequest {
  to: string;
  tripName: string;
  inviteUrl: string;
  fromName?: string;
}

// Trip-share invites go to other people, so they wait on the owner's recipient decision.
export async function sendTripInvite(req: InviteRequest): Promise<EmailResult> {
  void req;
  return { ok: false, error: "Invite emails are waiting on the owner's decision in the new system; copy the invite link instead." };
}

export async function emailOwner(req: EmailRequest): Promise<EmailResult> {
  const subject = (req.subject || "").trim();
  const body = (req.body || "").trim();
  if (!subject) return { ok: false, error: "subject required" };
  if (!body) return { ok: false, error: "body required" };
  if (subject.length > 200) return { ok: false, error: "subject too long (max 200)" };
  if (body.length > 50000) return { ok: false, error: "body too long (max 50000)" };
  return emailOwnerViaCore(subject, body);
}
