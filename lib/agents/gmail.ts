// Gmail read access for Compass — search + read the owner's inbox.
//
// AUTH (p1-apps): a read-only Google grant from the NEW credential bundle, injected as
// GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN. No token file is read or written;
// the refreshed access token is held in memory only.
//
// SCOPE NOTE: this module only ever calls read endpoints — the read-only
// guarantee here comes from what these functions do, not from the token.
//
// Contract: every exported function NEVER throws. Failures return
// { ok: false, error } so a missing token or a Google outage can't break a
// Compass turn.

import { emailAllowed } from "../newRoots";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const TIMEOUT_MS = 10_000;
const BODY_CHAR_CAP = 12_000;
const MAX_RESULTS_DEFAULT = 10;
const MAX_RESULTS_CAP = 25;

export interface GmailSearchHit {
  id: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export interface GmailMessageDetail {
  id: string;
  from: string;
  subject: string;
  date: string;
  body: string;
  truncated: boolean;
}

export type GmailResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; notConnected?: boolean };

interface Creds {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUri: string;
}


// p1-apps: ONLY the environment counts: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN
// injected by the NEW guard from the native credential bundle (a separately approved, read-only Gmail
// grant). No token.json, credentials.json or .env is ever opened.
function loadCreds(): { ok: true; creds: Creds } | { ok: false; error: string } {
  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const refreshToken = (process.env.GOOGLE_REFRESH_TOKEN || "").trim();
  if (clientId && clientSecret && refreshToken) {
    return { ok: true, creds: { clientId, clientSecret, refreshToken, tokenUri: DEFAULT_TOKEN_URI } };
  }
  return { ok: false, error: "Gmail isn't connected in the new system yet: its read-only Google grant is provisioned separately (the owner's call)." };
}

let tokenCache: { token: string; expiresAt: number } | null = null;

async function getAccessToken(): Promise<
  { ok: true; token: string } | { ok: false; error: string; notConnected?: boolean }
> {
  if (!emailAllowed()) {
    tokenCache = null;
    return { ok: false, error: "Email access is switched off right now (the owner's kill switch)." };
  }
  const now = Date.now();
  if (tokenCache && tokenCache.expiresAt > now + 60_000) {
    return { ok: true, token: tokenCache.token };
  }

  const loaded = loadCreds();
  if (!loaded.ok) return { ok: false, error: loaded.error, notConnected: true };
  const c = loaded.creds;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(c.tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: c.clientId,
        client_secret: c.clientSecret,
        refresh_token: c.refreshToken,
        grant_type: "refresh_token",
      }),
      signal: controller.signal,
    });

    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => "");
      if (bodyText.includes("invalid_grant")) {
        return {
          ok: false,
          notConnected: true,
          error: "Gmail isn't connected: Google rejected the refresh token (invalid_grant — revoked or expired).",
        };
      }
      return { ok: false, error: `Google token refresh failed: HTTP ${resp.status} ${bodyText.slice(0, 200)}` };
    }

    const data = (await resp.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return { ok: false, error: "Google token refresh returned no access_token" };
    tokenCache = { token: data.access_token, expiresAt: now + (data.expires_in ?? 3600) * 1000 };
    return { ok: true, token: data.access_token };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Google token refresh request failed: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

async function gmailFetch(
  path: string,
  token: string,
): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  // p1-apps (review 3): the email switch is re-checked immediately before EVERY Gmail request, including
  // each metadata read in a search's fan-out and requests made with a cached token, so a cut mid-operation
  // stops the very next request.
  if (!emailAllowed()) {
    tokenCache = null;
    return { ok: false, error: "Email access is switched off right now (the owner's kill switch)." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(`${GMAIL_API}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    if (resp.status === 401) {
      tokenCache = null; // force a fresh refresh on the next call
      return { ok: false, error: "Gmail rejected the access token (401). Retry; if it persists the stored token.json needs re-authing on the Sol machine." };
    }
    if (resp.status === 403) {
      return { ok: false, error: "Gmail returned 403 — the stored token may not carry the gmail.readonly scope, or the Gmail API isn't enabled on that Google Cloud project." };
    }
    if (resp.status === 429) return { ok: false, error: "Gmail API rate-limited (429) — try again shortly." };
    if (resp.status === 404) return { ok: false, error: "Gmail: message not found (it may have been deleted)." };
    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => "");
      return { ok: false, error: `Gmail API returned HTTP ${resp.status}: ${bodyText.slice(0, 200)}` };
    }
    return { ok: true, data: await resp.json() };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Gmail API request failed: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

function headerValue(headers: Array<{ name: string; value: string }> | undefined, name: string): string {
  return headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";
}

export async function searchGmail(
  query: string,
  maxResults?: number,
): Promise<GmailResult<{ results: GmailSearchHit[]; count: number }>> {
  const q = String(query || "").trim();
  if (!q) return { ok: false, error: "query is required" };
  const n = Math.min(MAX_RESULTS_CAP, Math.max(1, Math.trunc(Number(maxResults)) || MAX_RESULTS_DEFAULT));

  const auth = await getAccessToken();
  if (!auth.ok) return auth;

  const list = await gmailFetch(`/messages?q=${encodeURIComponent(q)}&maxResults=${n}`, auth.token);
  if (!list.ok) return list;

  const ids: string[] = Array.isArray(list.data.messages)
    ? list.data.messages.map((m: { id: string }) => m.id)
    : [];
  // Zero results is a successful search, not a failure.
  if (ids.length === 0) return { ok: true, results: [], count: 0 };

  const headerParams = "metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date";
  const metas = await Promise.all(
    ids.map((id) => gmailFetch(`/messages/${encodeURIComponent(id)}?format=metadata&${headerParams}`, auth.token)),
  );

  const results: GmailSearchHit[] = [];
  for (const m of metas) {
    if (!m.ok) continue; // one bad fetch shouldn't sink the whole search
    const headers = m.data.payload?.headers as Array<{ name: string; value: string }> | undefined;
    results.push({
      id: m.data.id,
      from: headerValue(headers, "From"),
      subject: headerValue(headers, "Subject"),
      date: headerValue(headers, "Date"),
      snippet: m.data.snippet || "",
    });
  }
  return { ok: true, results, count: results.length };
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  body?: { size?: number; data?: string };
  parts?: GmailPart[];
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data, "base64url").toString("utf-8");
}

// Most airline/hostel/booking-platform confirmations are html-only, so this
// fallback is load-bearing for the actual use case — not a nicety.
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Same intent as sol_email_review.py's payload walk, plus an html fallback.
// Exported for testing — pure function, no I/O.
export function extractBody(payload: GmailPart): string {
  let plain: string | null = null;
  let html: string | null = null;

  const walk = (part: GmailPart) => {
    const isAttachment = !!part.filename; // filename set → attachment/inline image, not body
    if (!isAttachment && part.body?.data) {
      if (part.mimeType === "text/plain" && plain == null) plain = decodeBase64Url(part.body.data);
      else if (part.mimeType === "text/html" && html == null) html = decodeBase64Url(part.body.data);
    }
    (part.parts || []).forEach(walk); // multipart/alternative, /mixed, /related all nest
  };
  walk(payload);

  if (plain != null) return plain;
  if (html != null) return htmlToText(html);
  return "(no readable text body found on this message)";
}

export async function getGmailMessage(messageId: string): Promise<GmailResult<GmailMessageDetail>> {
  const id = String(messageId || "").trim();
  if (!id) return { ok: false, error: "message_id is required" };

  const auth = await getAccessToken();
  if (!auth.ok) return auth;

  const msg = await gmailFetch(`/messages/${encodeURIComponent(id)}?format=full`, auth.token);
  if (!msg.ok) return msg;

  const headers = msg.data.payload?.headers as Array<{ name: string; value: string }> | undefined;
  const text = extractBody(msg.data.payload || {});
  const truncated = text.length > BODY_CHAR_CAP;

  return {
    ok: true,
    id: msg.data.id,
    from: headerValue(headers, "From"),
    subject: headerValue(headers, "Subject"),
    date: headerValue(headers, "Date"),
    body: truncated ? text.slice(0, BODY_CHAR_CAP) + "\n…[truncated]" : text,
    truncated,
  };
}
