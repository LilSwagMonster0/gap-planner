import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, configuredPin, pinCardHtml, sessionToken } from "@/lib/pin";

// /pin — the only route a locked-out remote client may reach besides /join.
// GET renders the card, POST exchanges the PIN for the gp_sid cookie.
// Standard PIN /auth handler.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Brute-force damper: a short PIN is only strong if guesses are slow.
// Per-process Map, a per-process attempt map — no store to keep in sync, and
// a restart costing an attacker nothing is fine at this threat level.
const ATTEMPTS = new Map<string, number[]>();
const MAX_ATTEMPTS = 6;
const LOCKOUT_S = 300;

function clientKey(req: NextRequest): string {
  return req.headers.get("cf-connecting-ip") || "unknown";
}

function rateLimited(key: string): boolean {
  const now = Date.now();
  const hits = (ATTEMPTS.get(key) || []).filter((t) => now - t < LOCKOUT_S * 1000);
  ATTEMPTS.set(key, hits);
  return hits.length >= MAX_ATTEMPTS;
}

function noteAttempt(key: string): void {
  const hits = ATTEMPTS.get(key) || [];
  hits.push(Date.now());
  ATTEMPTS.set(key, hits);
}

export async function GET(req: NextRequest) {
  const invite = req.nextUrl.searchParams.get("invite");
  const msg =
    invite === "invalid"
      ? "that invite link is no longer valid — ask the owner for a new one"
      : "";
  return new NextResponse(pinCardHtml(msg), {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  const key = clientKey(req);
  if (rateLimited(key)) {
    return NextResponse.json(
      { ok: false, error: "too many tries — wait 5 minutes" },
      { status: 429 },
    );
  }

  const pin = configuredPin();
  if (!pin) {
    // Fail closed. No PIN on disk means nobody gets in from outside.
    return NextResponse.json(
      { ok: false, error: "no PIN configured on the server" },
      { status: 503 },
    );
  }

  let given = "";
  try {
    const body = (await req.json()) as { pin?: unknown };
    given = String(body?.pin ?? "").trim();
  } catch {
    given = "";
  }

  if (!given || given !== pin) {
    noteAttempt(key);
    return NextResponse.json({ ok: false, error: "wrong pin" }, { status: 401 });
  }

  ATTEMPTS.delete(key);
  const res = NextResponse.json({ ok: true });
  // Explicit PIN sign-in selects owner mode, even after a revoked member visit.
  res.cookies.set('gp_member', '', { path: '/', maxAge: 0 });
  res.cookies.set(COOKIE, sessionToken(pin), {
    httpOnly: true,
    sameSite: "lax",
    // Secure only when the original request was HTTPS — cloudflared terminates
    // TLS upstream, so a hard `secure: true` would drop the cookie on loopback
    // testing. Same idiom as app/join/[token]/route.ts.
    secure: (req.headers.get("x-forwarded-proto") || "") === "https",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}
