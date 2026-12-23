// Live availability verification — open the property page in a headless
// browser with the user's dates pre-injected as URL params, wait for the
// JavaScript booking widget to render, then scrape what's actually shown.
// More reliable than CSS selectors per-site: we just grab page innerText
// and parse for prices + availability cues.
//
// Per-site URL params we know about:
//   hostelworld.com — ?from=YYYY-MM-DD&to=YYYY-MM-DD&guests=N
//   booking.com    — ?checkin=YYYY-MM-DD&checkout=YYYY-MM-DD&group_adults=N
//   airbnb.com     — ?check_in=YYYY-MM-DD&check_out=YYYY-MM-DD&adults=N
//   expedia.com    — ?chkin=YYYY-MM-DD&chkout=YYYY-MM-DD
//   tripadvisor    — ?d_in=YYYY-MM-DD&d_out=YYYY-MM-DD
// Anything else: open as-is. The text parser still extracts whatever
// prices the default page shows.

import { chromium, Browser } from "playwright";

export interface VerifyResult {
  available: boolean | null;       // true | false | null (unknown)
  prices: { amount: number; raw: string }[];
  lowestUsd: number | null;
  notes: string[];                 // sentences with availability/policy info
  blocked: boolean;                // captcha / cloudflare etc.
  finalUrl: string;
  injectedUrl: string;
  capturedAt: string;
  ms: number;
  error?: string;
  reason?: string;                 // human-readable explanation for null state
}

function injectDateParams(url: string, dates?: { start?: string; end?: string }, guests = 1): string {
  if (!dates?.start) return url;
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
  const start = dates.start;
  const end = dates.end || addDays(start, 3);
  const u = new URL(url);
  const set = (k: string, v: string) => u.searchParams.set(k, v);
  if (/hostelworld\.com$/.test(host)) {
    set("from", start);
    set("to", end);
    set("guests", String(guests));
  } else if (/booking\.com$/.test(host)) {
    set("checkin", start);
    set("checkout", end);
    set("group_adults", String(guests));
    set("no_rooms", "1");
  } else if (/airbnb\.com$/.test(host)) {
    set("check_in", start);
    set("check_out", end);
    set("adults", String(guests));
  } else if (/expedia\.[a-z.]+$/.test(host)) {
    set("chkin", start);
    set("chkout", end);
  } else if (/tripadvisor\.[a-z.]+$/.test(host)) {
    set("d_in", start);
    set("d_out", end);
  } else if (/hostelz\.com$/.test(host)) {
    set("checkin", start);
    set("checkout", end);
  }
  return u.toString();
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso);
  if (isNaN(+d)) return iso;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function extractPrices(text: string): { amount: number; raw: string }[] {
  const prices: { amount: number; raw: string }[] = [];
  const seen = new Set<string>();
  // Capture US$ / USD / $ — lots of formats.
  const re = /(?:US\$|USD\s?\$?|\$)\s?(\d{1,3}(?:,\d{3})|\d{2,5})(?:\s?(?:per |\/)\s?(?:night|day|person|pax|stay))?/gi;
  for (const m of text.matchAll(re)) {
    const n = parseInt(m[1].replace(/,/g, ""), 10);
    if (n >= 5 && n < 5000) {
      const raw = m[0].trim();
      if (!seen.has(raw)) {
        seen.add(raw);
        prices.push({ amount: n, raw });
      }
    }
  }
  // Also handle "from €23" / "£17" — convert with rough rates so we still rank.
  const fxRe = /(?:from\s+)?([€£])\s?(\d{1,3}(?:,\d{3})|\d{2,5})\b/g;
  const fx: Record<string, number> = { "€": 1.08, "£": 1.27 };
  for (const m of text.matchAll(fxRe)) {
    const n = parseInt(m[2].replace(/,/g, ""), 10);
    if (n >= 5 && n < 5000) {
      const usd = Math.round(n * (fx[m[1]] ?? 1));
      const raw = m[0].trim();
      if (!seen.has(raw)) { seen.add(raw); prices.push({ amount: usd, raw }); }
    }
  }
  return prices;
}

function inferAvailability(text: string, priceCount: number): boolean | null {
  const lower = text.toLowerCase();
  // Hard-positive: explicit booking CTAs near a real property
  if (/\b(book now|reserve now|book this|continue to book|reserve your stay|view availability|select your room)\b/.test(lower)) return true;
  // Specific sold-out phrases scoped to "for your dates" / "your selected dates"
  // — generic site chrome like "View all sold out hostels" won't trigger this.
  if (/\b(no rooms? available for (?:your |these |the selected )?dates|sold out for (?:your |these |the selected )?dates|fully booked for|not available for (?:your |these |the selected )?dates|0 (?:rooms|properties) available)\b/.test(lower)) return false;
  // 2+ distinct prices found => almost certainly has bookable inventory
  if (priceCount >= 2) return true;
  if (priceCount === 1) return null; // single price could be a "from" marketing rate
  return null;
}

const NOTE_RE = /([^.!?\n]*\b(availab|book|reserve|cancellation|deposit|sold out|fully booked|min(?:imum)? stay|check\s?in|check\s?out|no rooms|free wifi|breakfast|policy)\b[^.!?\n]*[.!?])/gi;
function extractNotes(text: string, max = 6): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const sample = text.slice(0, 12_000);
  for (const m of sample.matchAll(NOTE_RE)) {
    const s = m[0].replace(/\s+/g, " ").trim();
    if (s.length < 12 || s.length > 220) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function explainNull(r: VerifyResult, text: string, url: string): string | undefined {
  if (r.available !== null) return undefined;
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch {}
  if (/workaway\.info$/.test(host)) {
    return "Workaway is volunteer-based — no live prices to scrape. Open the link to message the host.";
  }
  if (/airbnb\.com\/[^/]+\/stays/.test(url)) {
    return "Airbnb category page (multiple listings) — no single rate. Open the link to browse.";
  }
  if (text.length < 1500) {
    return "Page returned almost no text — likely a redirect, login wall, or rendering failure.";
  }
  if (/cookie|consent|gdpr/i.test(text.slice(0, 500))) {
    return "Cookie banner blocked content — try opening the link directly.";
  }
  if (r.prices.length === 0) {
    return "Loaded the page but found no prices in the booking widget. May need date selection or login.";
  }
  if (r.prices.length === 1) {
    return "Only one price found — could be a 'from' marketing rate, not a confirmed booking.";
  }
  return "Loaded the page but couldn't confirm availability one way or the other.";
}

function isBlocked(text: string, statusIfKnown?: number): boolean {
  if (statusIfKnown && (statusIfKnown === 403 || statusIfKnown === 429 || statusIfKnown === 503)) return true;
  const lower = text.slice(0, 4000).toLowerCase();
  return /\b(verify (?:you are )?human|i am not a robot|captcha|cloudflare|access denied|rate limit|too many requests|are you a robot|press and hold|just a moment)\b/.test(lower);
}

// Best-effort cookie/consent banner dismissal. Tries the most common
// consent button patterns (OneTrust, Quantcast, Cookiebot, Booking, Workaway).
// Silently no-ops when nothing matches.
async function dismissConsent(page: import("playwright").Page): Promise<void> {
  const selectors = [
    "#onetrust-accept-btn-handler",
    "#cookie-accept",
    "#accept-cookies",
    'button[aria-label*="Accept" i]',
    'button[aria-label*="Agree" i]',
    'button[aria-label*="Got it" i]',
    'button[id*="cookie" i]',
    'button[class*="cookie" i]',
    'button[data-testid*="cookie" i]',
    'button[data-testid*="accept" i]',
    // Booking.com
    '#onetrust-banner-sdk button:has-text("OK")',
    'button:has-text("Accept all")',
    'button:has-text("Accept")',
    'button:has-text("Agree")',
    'button:has-text("I agree")',
    'button:has-text("Got it")',
    // Workaway "Continue" / "Agree"
    'button:has-text("Continue")',
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 350 }).catch(() => false)) {
        await btn.click({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(250);
        break;
      }
    } catch { /* ignore and try next */ }
  }
}

let _browser: Browser | null = null;
async function getBrowser(): Promise<Browser> {
  if (_browser && _browser.isConnected()) return _browser;
  _browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
  });
  return _browser;
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export async function verifyAvailability(opts: {
  url: string;
  dates?: { start?: string; end?: string };
  guests?: number;
  timeoutMs?: number;
}): Promise<VerifyResult> {
  const t0 = Date.now();
  const guests = opts.guests ?? 1;
  const injectedUrl = injectDateParams(opts.url, opts.dates, guests);
  const timeout = opts.timeoutMs ?? 22_000;

  let result: VerifyResult = {
    available: null,
    prices: [],
    lowestUsd: null,
    notes: [],
    blocked: false,
    finalUrl: opts.url,
    injectedUrl,
    capturedAt: new Date().toISOString(),
    ms: 0,
  };

  let browser: Browser | null = null;
  // Declared outside the try so the finally block can always close them,
  // even if an inner step (newPage, goto, evaluate) throws.
  let ctx: import("playwright").BrowserContext | null = null;
  try {
    browser = await getBrowser();
    ctx = await browser.newContext({
      userAgent: UA,
      viewport: { width: 1280, height: 900 },
      locale: "en-US",
      timezoneId: "America/New_York",
      extraHTTPHeaders: {
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    const page = await ctx.newPage();
    let httpStatus: number | undefined;
    page.on("response", (r) => {
      if (r.url() === injectedUrl || r.url() === opts.url) httpStatus = r.status();
    });

    try {
      await page.goto(injectedUrl, { waitUntil: "domcontentloaded", timeout });
      // Let JS settle — booking widgets render after initial DOM.
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
      await page.waitForTimeout(1200);
      // Dismiss cookie/consent banners — many sites block content behind them.
      await dismissConsent(page);
      // Scroll to trigger lazy-loaded booking widgets and price grids.
      await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight / 2, behavior: "auto" })).catch(() => {});
      await page.waitForTimeout(800);
      await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "auto" })).catch(() => {});
      await page.waitForTimeout(1200);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" })).catch(() => {});
      await page.waitForTimeout(600);
    } catch (e: any) {
      result.error = `nav: ${e?.message || e}`;
    }

    let text = "";
    try {
      text = await page.evaluate(() => document.body?.innerText || "");
    } catch {}

    result.finalUrl = page.url();
    result.blocked = isBlocked(text, httpStatus);

    // Detect soft-redirects: site silently bounced our deep URL to a
    // generic listing or 404 page. We can spot this when the host stayed
    // the same but the path changed materially (e.g. hostelworld.com/p/1234
    // → hostelworld.com/hostels/ or /404).
    let softRedirected = false;
    try {
      const target = new URL(opts.url);
      const final = new URL(result.finalUrl);
      if (target.hostname === final.hostname) {
        const targetPath = target.pathname.replace(/\/+$/, "");
        const finalPath = final.pathname.replace(/\/+$/, "");
        if (
          /\/(404|not[-_]?found|search|hostels|hotels)\b/i.test(finalPath) &&
          finalPath !== targetPath &&
          !finalPath.startsWith(targetPath)
        ) {
          softRedirected = true;
        }
      }
    } catch {}

    if (!result.blocked && !softRedirected) {
      result.prices = extractPrices(text);
      result.lowestUsd = result.prices.length ? Math.min(...result.prices.map((p) => p.amount)) : null;
      result.available = inferAvailability(text, result.prices.length);
      result.notes = extractNotes(text);
      result.reason = explainNull(result, text, opts.url);
    } else if (softRedirected) {
      result.available = false;
      result.reason = "Page no longer exists — site redirected our request to a listing/404. Property may be removed.";
    }

  } catch (e: any) {
    result.error = String(e?.message || e);
  } finally {
    // Always close — orphan contexts pile up Chromium memory fast.
    if (ctx) await ctx.close().catch(() => {});
  }

  result.ms = Date.now() - t0;
  return result;
}
