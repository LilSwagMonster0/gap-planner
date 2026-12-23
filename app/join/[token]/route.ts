import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { MEMBER_COOKIE } from "@/lib/active-trip";
import { COOKIE as PIN_COOKIE, configuredPin, memberSessionToken } from "@/lib/pin";

// Prisma + the PIN file read make this Node-only. Explicit, so nothing can
// quietly move it to edge.
export const runtime = "nodejs";

type Ctx = { params: Promise<{ token: string }> };

// GET /join/<token> — sets the gp_member cookie + redirects into the app.
//
// This is the single entry point a member should bookmark. Re-visiting it
// re-issues the cookie on whatever domain the app is currently served from,
// which is what makes the rotating Cloudflare tunnel survivable.
//
// IMPORTANT: we use a RELATIVE Location header ("/map") instead of an
// absolute URL. Cloudflared (in default Quick Tunnel mode) forwards the
// request to localhost:7700 with `Host: localhost:7700`, so Next.js
// computes `req.url` as `http://localhost:7700/...`. If we redirect with
// `new URL("/map", req.url)` the Location header carries `localhost:7700`
// — which the friend's browser can't reach, producing "this site can't
// be reached." A relative Location lets the BROWSER resolve the target
// against the URL it actually requested (the public tunnel URL), so the
// final navigation stays on a reachable hostname.
export async function GET(req: NextRequest, { params }: Ctx) {
  const { token } = await params;
  const member = await prisma.tripMember.findUnique({ where: { token } });

  if (!member || member.revoked) {
    // Friendly fail page rather than a bare 404. Relative Location for the
    // same reason as the success path below.
    //
    // ALSO clear gp_member. The PIN middleware bounces any gp_member-only
    // visitor here; if we left a dead cookie behind, that bounce would loop
    // forever. Invariant: this route never returns with gp_member still set
    // unless it also minted gp_sid.
    const res = new NextResponse(null, { status: 302 });
    res.headers.set("Location", "/pin?invite=invalid");
    res.cookies.set(MEMBER_COOKIE, "", { path: "/", maxAge: 0 });
    res.cookies.set(PIN_COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  }

  // Valid token but no PIN on disk — fail closed, and again do not leave a
  // gp_member cookie that would bounce back here.
  const pin = configuredPin();
  if (!pin) {
    const res = new NextResponse(null, { status: 302 });
    res.headers.set("Location", "/pin");
    res.cookies.set(MEMBER_COOKIE, "", { path: "/", maxAge: 0 });
    res.cookies.set(PIN_COOKIE, "", { path: "/", maxAge: 0 });
    return res;
  }

  // Touch lastSeenAt so the owner can see who's actually opened their link.
  await prisma.tripMember
    .update({ where: { id: member.id }, data: { lastSeenAt: new Date() } })
    .catch(() => {});

  const res = new NextResponse(null, { status: 302 });
  res.headers.set("Location", "/map");
  // HttpOnly so JS can't read the token. SameSite=lax is the right balance
  // for a top-level redirect from email. Long expiry — when the tunnel
  // rotates, the member just re-clicks their bookmark.
  const secure =
    (req.headers.get("x-forwarded-proto") || req.nextUrl.protocol.replace(":", "")) === "https";
  res.cookies.set(MEMBER_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // Mark secure only when the original request came in over HTTPS — the
    // forwarded protocol header is most reliable here since cloudflared
    // terminates TLS upstream of our local server.
    secure,
    path: "/",
    maxAge: 60 * 60 * 24 * 365, // 1 year
  });
  // A member session is bound to this exact source token, never an owner cookie.
  res.cookies.set(PIN_COOKIE, memberSessionToken(pin, token), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return res;
}
