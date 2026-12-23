// PIN perimeter for gap_planner — the Node-only half of the gate.
//
// your-app.example.com is a NAMED Cloudflare tunnel straight to :7700 with no
// Cloudflare Access in front of it, so before this module every route on the
// app — /api/picks included — answered 200 to the open internet. This is the
// same kind of PIN perimeter, implemented for Next.
//
// Semantics follow a prior Python app (_configured_pin/_session_token/
// _is_remote/_rate_limited/_authed/_pin_page). Deliberately the SAME PIN, so
// the owner has one number for every surface; deliberately a DIFFERENT HMAC
// message, so another app's cookie is not a gap cookie.
//
// Node runtime only (node:crypto). Never import this from an edge module.

import { createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE = "gp_sid";

/** The numeric PIN: env GAP_PIN -> env AURORA_PIN -> env SOL_PIN. "" = none.
 *  p1-apps: the PIN is the environment only (all injected from the NEW credential bundle); no PIN file is
 *  ever read. */
export function configuredPin(): string {
  return (
    (process.env["GAP_PIN"] || "").trim() ||
    (process.env["AURORA_PIN"] || "").trim() ||
    (process.env["SOL_PIN"] || "").trim()
  );
}

/**
 * Cookie value proving PIN knowledge. Derived from the PIN itself, so it
 * invalidates the moment the PIN changes and needs no server-side store.
 * Message string is app-specific so another app's cookie won't cross over.
 */
export function sessionToken(pin: string): string {
  // v1 was also handed to invited members. Invalidate it rather than retaining
  // an owner-equivalent credential after a member is removed.
  return createHmac("sha256", pin).update("gap-owner-session-v2").digest("hex");
}

export function memberSessionToken(pin: string, token: string): string {
  return createHmac('sha256', pin).update('gap-member-session-v2:' + token).digest('hex');
}

export function memberSessionAuthorized(token: string, cookieValue: string | undefined): boolean {
  const pin = configuredPin();
  if (!pin || !/^[A-Za-z0-9_-]{32}$/.test(token)) return false;
  const actual = Buffer.from(cookieValue ?? ''), expected = Buffer.from(memberSessionToken(pin, token));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * True when the request came from the internet rather than this Mac.
 *
 * Host is USELESS here: ~/.cloudflared/config.yml sets `httpHostHeader:
 * localhost` globally, so every tunnel request arrives claiming Host:
 * localhost. Cloudflare's own stamps are the only honest signal. Loopback and
 * plain LAN callers therefore stay open — which is what scripts/smoke_apps.py
 * and Sol's own fetches rely on.
 */
export function isRemote(headers: Headers): boolean {
  return Boolean(headers.get("cf-ray") || headers.get("cf-connecting-ip"));
}

export function authed(cookieValue: string | undefined | null): boolean {
  const pin = configuredPin();
  if (!pin) return false; // fail closed — no PIN configured, no remote access
  const given = cookieValue || "";
  const want = sessionToken(pin);
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(want, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Self-contained PIN card: inline style + script, zero external fetches,
 * because a locked-out client can't load /_next chunks either. Adapted from
 * a prior Python PIN page, restyled to gap_planner's palette (#03050A,
 * the app's themeColor).
 */
export function pinCardHtml(msg = ""): string {
  const seed = msg ? msg.replace(/[<>&"]/g, "") : "";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Gap Year Planner</title><style>
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:radial-gradient(120% 90% at 50% 6%,#0A1020 0%,#03050A 68%);
 color:#EFEAE0;font:400 15px/1.5 -apple-system,BlinkMacSystemFont,Inter,sans-serif;
 display:grid;place-items:center;padding:24px}
.card{width:min(340px,100%);text-align:center}
.rule{height:2px;width:min(260px,70vw);margin:0 auto 34px;border-radius:2px;
 background:linear-gradient(90deg,transparent,#7BFFB0,#8FD9FF,#C6A7FF,transparent);
 filter:blur(.4px);animation:drift 6s ease-in-out infinite}
@keyframes drift{0%,100%{opacity:.55;transform:translateY(0) scaleX(1)}
 50%{opacity:1;transform:translateY(-3px) scaleX(1.06)}}
h1{font:300 19px/1.3 inherit;letter-spacing:.02em;margin:0 0 6px}
p{margin:0 0 26px;color:#93A6BC;font-size:13px}
input{width:100%;padding:13px 16px;border-radius:12px;text-align:center;
 border:1px solid rgba(155,255,200,.22);background:rgba(6,11,22,.72);
 color:#EFEAE0;font:500 22px/1 ui-monospace,SFMono-Regular,Menlo,monospace;
 letter-spacing:.42em;text-indent:.42em;outline:none;-webkit-appearance:none}
input:focus{border-color:rgba(155,255,200,.55);box-shadow:0 0 0 4px rgba(123,255,176,.07)}
button{margin-top:14px;width:100%;padding:12px;border-radius:12px;cursor:pointer;
 border:1px solid rgba(155,255,200,.3);background:rgba(123,255,176,.1);
 color:#CFE9DC;font:500 14px/1 inherit;letter-spacing:.02em}
button:active{transform:translateY(1px)}
.err{min-height:18px;margin-top:14px;color:#FF8A6B;font-size:12.5px;opacity:0;
 transition:opacity .2s}
.err.show{opacity:1}
</style></head><body><div class="card">
<div class="rule"></div>
<h1>Gap Year Planner is locked</h1>
<p>enter your pin</p>
<input id="p" inputmode="numeric" autocomplete="one-time-code" maxlength="12" autofocus>
<button id="go">unlock</button>
<div class="err" id="e">${seed}</div>
</div><script>
var p=document.getElementById("p"),b=document.getElementById("go"),e=document.getElementById("e");
if(e.textContent.trim())e.classList.add("show");
function fail(m){e.textContent=m;e.classList.add("show");p.value="";p.focus()}
async function go(){
  var v=p.value.trim(); if(!v) return;
  b.disabled=true; e.classList.remove("show");
  try{
    var r=await fetch("/pin",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({pin:v})});
    var d=await r.json().catch(function(){return {}});
    if(r.ok&&d.ok){ location.reload(); return; }
    fail(d.error||"wrong pin");
  }catch(x){ fail("couldn't reach the planner"); }
  b.disabled=false;
}
b.addEventListener("click",go);
p.addEventListener("keydown",function(ev){if(ev.key==="Enter")go();});
</script></body></html>`;
}
