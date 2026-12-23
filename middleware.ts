import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, authed, isRemote, pinCardHtml, memberSessionAuthorized } from "@/lib/pin";
import { activeMember } from "@/lib/member-access";

// PIN perimeter. your-app.example.com is a named Cloudflare tunnel with no
// Access policy in front of it, so without this every route — /api/picks
// included — answered 200 to the open internet.
//
// Node runtime, not edge: lib/pin.ts uses node:crypto, and the PIN comes from
// the environment (the NEW job's pin wrapper). next 15.5.16 compiles middleware
// with `pageRuntime === 'nodejs'` onto the server (build/entries.js
// runDependingOnPageType) and next-server's loadNodeMiddleware serves it.
export const config = { runtime: "nodejs" };

// No `matcher`. It runs on every path and the exemptions are done in code
// below, so no regex slip can silently unlock a route.

const MEMBER_COOKIE = "gp_member";

const DATA_EXT = [".js", ".css", ".map", ".png", ".svg", ".ico", ".woff2", ".json"];

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;

  // 1. Always open: the PIN card itself, the invite entry point, the favicons.
  if (
    path === "/pin" ||
    path.startsWith("/join/") ||
    path === "/favicon.ico" ||
    path === "/favicon.svg"
  ) {
    return NextResponse.next();
  }

  // 2. Not from Cloudflare = this Mac. Sol's own loopback calls and
  //    scripts/smoke_apps.py stay unauthenticated. This is ONLY safe because the
  //    app binds 127.0.0.1 (package.json `-H 127.0.0.1`, moatsfix): bound to *,
  //    any LAN or tailnet device skipped the PIN by simply not sending cf-ray.
  if (!isRemote(req.headers)) return NextResponse.next();

  // 3. Already unlocked.
  if (authed(req.cookies.get(COOKIE)?.value)) return NextResponse.next();

  // 4. Work out up front whether this is a navigation or a sub-resource — both
  //    the member upgrade and the lockout response branch on it.
  const isData =
    path.startsWith("/api/") ||
    path.startsWith("/_next/") ||
    DATA_EXT.some((ext) => path.endsWith(ext));
  const dest = (req.headers.get("sec-fetch-dest") || "").toLowerCase();
  const isNavigation =
    req.method === "GET" &&
    !isData &&
    ["", "document", "empty", "iframe"].includes(dest);

  const member = req.cookies.get(MEMBER_COOKIE)?.value;
  if (member && memberSessionAuthorized(member, req.cookies.get(COOKIE)?.value)) {
    // Node middleware validates the source on every member request. A cached
    // browser session cannot survive source revocation or token rotation.
    try { if (await activeMember(member)) return NextResponse.next(); }
    catch { /* Source unavailable: remain locked. */ }
  }

  // 5. An invited member arriving with only their gp_member cookie. Run them
  //    through /join/<token>, which is the only place that can validate the
  //    token against Prisma and mints its distinct member gp_sid on the way
  //    through. The join route NEVER leaves gp_member
  //    set without also minting gp_sid — that invariant is what makes this
  //    incapable of looping.
  //
  //    REWRITE, not redirect. A middleware Location header must be absolute:
  //    server/web/adapter.js does `new NextURL(location)` over it and throws
  //    ERR_INVALID_URL on a relative path (verified — it 500s). And an absolute
  //    one would carry http://localhost/, because ~/.cloudflared/config.yml
  //    sets `httpHostHeader: localhost` — the exact "site can't be reached"
  //    trap app/join/[token]/route.ts documents. A rewrite stays server-side:
  //    the join route runs, sets both cookies, and emits its own RELATIVE 302
  //    to /map, which the browser resolves against your-app.example.com.
  //
  //    Navigations only. A sub-resource fetch carrying just gp_member gets the
  //    401 below; the member's next document load upgrades them, and every
  //    request after that already has gp_sid.
  if (member && isNavigation) {
    const url = req.nextUrl.clone();
    url.pathname = `/join/${member}`;
    url.search = "";
    return NextResponse.rewrite(url);
  }

  // 6. Locked out. A person in a browser must see the card, never a raw 401.
  //    Data requests get a 401 the frontend already degrades on.
  if (isNavigation) {
    // Return the card body inline rather than redirecting to /pin, so the
    // locked page needs zero further requests to render.
    return new NextResponse(pinCardHtml(), {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return NextResponse.json({ error: "locked", pin_required: true }, { status: 401 });
}
