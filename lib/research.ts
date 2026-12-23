// Research lib — Tavily advanced search with raw page content, date-aware
// queries, plus a second-pass extract for the top candidates so we can pull
// real prices, dorm/private types, dates, and availability hints out of the
// actual page text. Returns rich option cards.
//
// Tavily is paid. With Sol's hands.consumers flag on, each research run asks
// Sol's Hands registry first (lib/sol-hands.ts): one Approve covers one run for
// that exact query (its searches and the extract of the top pages). Without a
// yes nothing is called and the note says so. Flag off: unchanged.

import { permitPaidTool } from "./sol-hands";

export type PickKind = "STAY" | "TRANSIT" | "FOOD" | "ACTIVITY";

export interface DateRange { start?: string; end?: string }

export interface ResearchOption {
  kind: PickKind;
  title: string;
  summary: string;             // 1-2 sentence pitch from snippet
  url: string;
  source: string;              // domain
  photoUrl: string | null;
  priceUsd: number | null;     // lowest USD found
  priceNote: string | null;    // raw "from $14/night" if matchable
  roomTypes: string[];         // dorm, private, single, double…
  availability: string | null; // best-effort sentence with availability/seasonality
  dates: string[];             // raw date mentions
  rating: number | null;       // 0–10 if found
}

const DOMAIN_BLACKLIST = new Set([
  "youtube.com", "youtu.be", "tiktok.com", "pinterest.com", "x.com", "twitter.com",
  "facebook.com", "instagram.com",
]);

function shortDomain(u: string): string {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function fmtDateLabel(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(+d)) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// Build the actual search query. Date range is always appended when known —
// this is the single biggest lever for "I want availability for these dates."
function buildQuery(kind: PickKind, locationName: string, userQuery: string, dates?: DateRange): string {
  const ctx = locationName ? `in ${locationName}` : "";
  const dateChunk = dates?.start
    ? ` ${fmtDateLabel(dates.start)}${dates.end ? ` to ${fmtDateLabel(dates.end)}` : ""}`
    : "";
  const q = userQuery?.trim();
  switch (kind) {
    case "STAY":
      return q
        ? `${q} ${ctx} hostel OR Workaway OR Airbnb dorm bed price availability${dateChunk}`
        : `cheap hostels Workaway ${ctx} solo backpacker dorm bed price availability${dateChunk}`;
    case "TRANSIT":
      return q
        ? `${q} ${ctx} bus OR train OR flight schedule price${dateChunk}`
        : `bus train flight schedule price ${ctx}${dateChunk}`;
    case "FOOD":
      return q
        ? `${q} ${ctx} restaurant menu hours opening`
        : `best local food restaurants ${ctx} opening hours menu`;
    case "ACTIVITY":
      return q
        ? `${q} ${ctx} schedule departure times price booking${dateChunk}`
        : `top activities tours day trips ${ctx} schedule departure times price${dateChunk}`;
  }
}

// Pull every plausible USD price out of a chunk of text. Returns lowest +
// the first matching raw phrase ("from $14/night").
function parsePrice(text: string): { lowest: number | null; raw: string | null } {
  const matches: Array<{ n: number; raw: string }> = [];
  const phraseRe = /(?:from |starting (?:at |from )?|as low as )?\$\s?(\d{1,3}(?:,\d{3})|\d{2,5})(?:\s?(?:per |\/)\s?(?:night|day|person|pax|hour|trip))?/gi;
  for (const m of text.matchAll(phraseRe)) {
    const n = parseInt(m[1].replace(/,/g, ""), 10);
    if (n >= 5 && n < 5000) matches.push({ n, raw: m[0].trim() });
  }
  if (!matches.length) return { lowest: null, raw: null };
  // Tie raw phrase to the lowest price so the chip on the card stays honest.
  matches.sort((a, b) => a.n - b.n);
  return { lowest: matches[0].n, raw: matches[0].raw };
}

const ROOM_TYPE_TERMS = ["dorm", "private room", "single", "double", "twin", "ensuite", "shared", "mixed dorm", "female dorm"];
function parseRoomTypes(text: string): string[] {
  const found = new Set<string>();
  const lower = text.toLowerCase();
  for (const term of ROOM_TYPE_TERMS) {
    if (lower.includes(term)) found.add(term);
  }
  return [...found].slice(0, 5);
}

const DATE_RE = /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:[-–—]\d{1,2})?(?:,?\s+20\d{2})?\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b20\d{2}-\d{2}-\d{2}\b/gi;
function parseDates(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(DATE_RE)) seen.add(m[0]);
  return [...seen].slice(0, 6);
}

// Best-effort availability/seasonality sentence.
const AVAIL_RE = /([^.!?]*\b(availab|book|reserve|sold out|no vacancy|sea[s]on|year-round|closed|opens?|closes?|peak|low season|shoulder|reservation|advance)\b[^.!?]*[.!?])/gi;
function parseAvailability(text: string): string | null {
  const sample = text.slice(0, 4000); // first chunk only
  const m = sample.match(AVAIL_RE);
  if (!m || !m.length) return null;
  return m[0].trim().replace(/\s+/g, " ").slice(0, 240);
}

const RATING_RE = /\b(\d(?:\.\d)?)\s*(?:\/|out of)\s*10\b|\b(\d(?:\.\d)?)\s*\/\s*5(?:\s*stars?)?/i;
function parseRating(text: string): number | null {
  const m = text.match(RATING_RE);
  if (!m) return null;
  if (m[1]) return parseFloat(m[1]);
  if (m[2]) return Math.round(parseFloat(m[2]) * 2 * 10) / 10; // /5 → /10
  return null;
}

// Server-side OpenGraph image fetch. Best-effort — fails silently.
async function fetchOgImage(url: string, timeoutMs = 4000): Promise<string | null> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (gap-planner research)",
        "Accept": "text/html,application/xhtml+xml",
      },
      signal: ac.signal,
      redirect: "follow",
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const ct = r.headers.get("content-type") || "";
    if (!ct.includes("html")) return null;
    const reader = r.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < 100_000) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) { chunks.push(value); total += value.length; }
    }
    try { reader.cancel(); } catch {}
    const html = new TextDecoder().decode(
      chunks.reduce((acc, c) => {
        const merged = new Uint8Array(acc.length + c.length);
        merged.set(acc); merged.set(c, acc.length);
        return merged;
      }, new Uint8Array()),
    );
    const m = html.match(/<meta\s+(?:property|name)=["'](?:og:image(?::url)?|twitter:image)["']\s+content=["']([^"']+)["']/i)
           || html.match(/<meta\s+content=["']([^"']+)["']\s+(?:property|name)=["'](?:og:image(?::url)?|twitter:image)["']/i);
    if (!m) return null;
    let img = m[1];
    if (img.startsWith("//")) img = "https:" + img;
    if (img.startsWith("/")) {
      const u = new URL(url);
      img = `${u.protocol}//${u.host}${img}`;
    }
    return img;
  } catch {
    return null;
  }
}

// Tavily extract — fetches full page text via Tavily's own scraper, much
// more reliable than parsing raw HTML ourselves. Used for the top N hits.
async function tavilyExtract(apiKey: string, urls: string[]): Promise<Record<string, string>> {
  if (urls.length === 0) return {};
  try {
    const r = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, urls }),
    });
    if (!r.ok) return {};
    const j = await r.json();
    const out: Record<string, string> = {};
    for (const e of j.results || []) {
      if (e.url && e.raw_content) out[e.url] = String(e.raw_content);
    }
    return out;
  } catch {
    return {};
  }
}

async function tavilySearch(apiKey: string, query: string, opts: { advanced?: boolean; raw?: boolean; max?: number } = {}): Promise<any[]> {
  try {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: opts.max ?? 5,
        search_depth: opts.advanced ? "advanced" : "basic",
        include_raw_content: !!opts.raw,
        include_answer: false,
      }),
    });
    if (!r.ok) return [];
    const j = await r.json();
    return j.results || [];
  } catch {
    return [];
  }
}

// ─── Listicle detection + hostel name extraction ──────────────────────────
// Pages like "10 best hostels in Rio" or category pages like
// `airbnb.com/brazil/stays/hostels` are aggregators, not real properties.
// We treat them as a *source of names* rather than results themselves.
function isListicle(title: string, url: string): boolean {
  const t = (title || "").toLowerCase();
  // Title-based
  if (/\b(best|top|cheapest|recommended|guide to|where to stay|coolest|ultimate|prices? \d|itinerary)\b/.test(t)) return true;
  if (/\b\d{1,2}\s+(?:best|top|hostels?|places)\b/.test(t)) return true;
  if (/\bhostels? (?:in|of|near) /.test(t) && /(?:from \$|prices?|reviews?|map|guide|cheap)/.test(t)) return true;
  // URL-based
  if (/\/(blog|articles?|guides?|posts?|stories|inspiration)\//.test(url)) return true;
  if (/\/(top-|best-|cheapest-)/.test(url)) return true;
  // Airbnb category pages: /<region>/stays/<type> or /<region>/stays
  if (/airbnb\.com\/[^/]+\/stays(?:\/|$)/.test(url) && !/airbnb\.com\/rooms\//.test(url)) return true;
  // Hostelz country/city aggregators (not a /hostel/<slug>/ property page)
  if (/hostelz\.com\/hostels-in\//.test(url)) return true;
  // Booking listing search results (not /hotel/...)
  if (/booking\.com\/(?:searchresults|country|city|region)/.test(url)) return true;
  // Hostelworld country/city listings (real properties live at /hostels/p/<id>/)
  if (/hostelworld\.com\/(?:s\/|st\/hostels\/(?:europe|north-america|south-america|asia|africa|oceania|continent|country|city)\/)/.test(url)) return true;
  if (/hostelworld\.com\/hostels\/[^/]+(?:\/?$)/.test(url) && !/\/hostels\/p\//.test(url)) return true;
  // Workaway aggregator/search pages (vs. /host/<id> single host)
  if (/workaway\.info\/[^/]+\/(hostlist|search|country|region)/.test(url)) return true;
  return false;
}

// Junk: FAQ/help/about/terms — not a useful card.
function isJunkPage(url: string, title: string): boolean {
  const t = (title || "").toLowerCase();
  if (/\b(faq|help|support|contact|about|privacy|terms|cookie policy|sitemap)\b/.test(t)) return true;
  if (/\/(faq|help|support|contact|about|privacy|terms|sitemap)(?:\/|$)/.test(url)) return true;
  return false;
}

// Hostelworld / Booking / Hostelz / Airbnb property URL patterns. Heuristic.
function isPropertyPageUrl(url: string): boolean {
  return /hostelworld\.com\/(?:pwa\/)?hosteldetails/.test(url)
      || /hostelworld\.com\/(?:st\/)?hostels\/p\//.test(url)
      || /booking\.com\/hotel\//.test(url)
      || /hostelz\.com\/hostel\//.test(url)
      || /airbnb\.com\/rooms\//.test(url)
      || /tripadvisor\.[a-z.]+\/Hotel_Review/.test(url);
}

const HOSTEL_SUFFIX = "(?:Hostel|Hostal|Hostels|Hostal\\.|Pousada|Backpackers|Backpacker|Inn|Lodge|Guesthouse|Casa)";
function extractHostelNames(text: string, max = 12): string[] {
  if (!text) return [];
  const names = new Set<string>();
  // 1. List/heading patterns: "1. Foo Hostel", "## Foo Hostel", "**Foo Hostel**"
  const headerRe = new RegExp(`(?:^|\\n)\\s*(?:\\d{1,2}[.)]\\s+|##+\\s+|\\*\\*)\\s*([A-Z][\\w '&.\\-/–]{2,60}\\s+${HOSTEL_SUFFIX})\\b`, "g");
  for (const m of text.matchAll(headerRe)) names.add(cleanName(m[1]));
  // 2. Inline capitalized phrase ending with a hostel suffix
  const inlineRe = new RegExp(`\\b([A-Z][\\w'&.\\-]+(?:\\s+(?:de\\s+|do\\s+|da\\s+|the\\s+|los\\s+|las\\s+|el\\s+|la\\s+)?[A-Z][\\w'&.\\-]+){0,4}\\s+${HOSTEL_SUFFIX})\\b`, "g");
  for (const m of text.matchAll(inlineRe)) names.add(cleanName(m[1]));
  // Filter out junk + dedupe similar
  const cleaned = [...names]
    .map((n) => n.trim())
    .filter((n) => n.length >= 6 && n.length <= 80)
    .filter((n) => !/^(Best|Top|Cheap|Cheapest|All|Our|Their|This|That|Some|Many|Most|Other|New)/i.test(n))
    // toss generic phrases like "Hostel Hostel" or "Backpackers Hostel"
    .filter((n) => !/^(Hostel|Hostels|Hostal|Pousada|Backpackers|Inn|Lodge|Guesthouse|Casa)\s+(Hostel|Hostal|Pousada|Backpackers|Inn|Lodge|Guesthouse|Casa)$/i.test(n));
  // Prefer longer + earlier; also dedupe by lowercase comparison
  const seenLower = new Set<string>();
  const out: string[] = [];
  for (const n of cleaned) {
    const key = n.toLowerCase().replace(/\s+/g, " ");
    if (seenLower.has(key)) continue;
    seenLower.add(key);
    out.push(n);
    if (out.length >= max) break;
  }
  return out;
}

function cleanName(s: string): string {
  return s.replace(/\s+/g, " ").replace(/[*_`]/g, "").trim();
}

export async function researchOptions(opts: {
  kind: PickKind;
  locationName: string;
  userQuery: string;
  maxResults?: number;
  dates?: DateRange;
}): Promise<{ options: ResearchOption[]; note: string | null; query: string; extractedTexts: Record<string, string> }> {
  const tavily = (process.env.TAVILY_API_KEY || "").trim();
  if (!tavily) {
    return {
      options: [],
      note: "No TAVILY_API_KEY configured. Set it in apps/gap_planner/.env to enable web research.",
      query: "",
      extractedTexts: {},
    };
  }

  const query = buildQuery(opts.kind, opts.locationName, opts.userQuery, opts.dates);
  const max = Math.min(10, Math.max(3, opts.maxResults ?? 8));

  const permit = await permitPaidTool("web_search", "tavily_search", {
    purpose: `gap_planner research: ${query}`,
    requester: "apps/gap_planner/research",
  });
  if (!permit.allowed) {
    return { options: [], note: `Web research not run: ${permit.note}`, query, extractedTexts: {} };
  }

  // ── PASS 1: broad search ──
  let results = await tavilySearch(tavily, query, { advanced: true, raw: true, max: max + 6 });
  results = results
    .filter((res) => res.url)
    .filter((res) => !DOMAIN_BLACKLIST.has(shortDomain(res.url)))
    .filter((res) => !isJunkPage(res.url, res.title || ""));

  // ── PASS 2 (STAY only): mine names from listicles, fan-out per-name lookups ──
  // The first pass usually returns a mix of "10 Best Hostels in X" pages and
  // a handful of real property pages. We want mostly real properties, so we
  // pull hostel names out of the listicles and look each one up directly.
  let filtered: any[];
  if (opts.kind === "STAY") {
    const properties: any[] = [];
    const listicles: any[] = [];
    for (const r of results) {
      (isListicle(r.title || "", r.url) && !isPropertyPageUrl(r.url) ? listicles : properties).push(r);
    }

    // Extract names from listicle raw_content. May be truncated; that's fine.
    const candidateNames = new Set<string>();
    for (const lst of listicles) {
      const text = (lst.raw_content || lst.content || "") as string;
      for (const n of extractHostelNames(text, 8)) candidateNames.add(n);
    }
    const names = [...candidateNames].slice(0, 8);

    // Per-name targeted searches in parallel — basic depth + small max keeps cost down.
    const cityHint = opts.locationName ? ` ${opts.locationName}` : "";
    const dateHint = opts.dates?.start
      ? ` ${fmtDateLabel(opts.dates.start)}${opts.dates.end ? ` to ${fmtDateLabel(opts.dates.end)}` : ""}`
      : "";
    const lookups = await Promise.all(
      names.map((name) =>
        tavilySearch(
          tavily,
          `"${name}"${cityHint} hostel price availability${dateHint}`,
          { advanced: false, raw: true, max: 3 },
        ).then((rs) => ({ name, results: rs })),
      ),
    );

    // For each name, pick the best property-looking result.
    const lookedUp: any[] = [];
    for (const { name, results: rs } of lookups) {
      const filteredRs = rs.filter((r) => r.url && !DOMAIN_BLACKLIST.has(shortDomain(r.url)) && !isJunkPage(r.url, r.title || ""));
      const property = filteredRs.find((r) => isPropertyPageUrl(r.url))
                    || filteredRs.find((r) => !isListicle(r.title || "", r.url));
      if (property) {
        // Bias the title to the looked-up name so cards are clear.
        if (property.title && !property.title.toLowerCase().includes(name.toLowerCase().slice(0, 12))) {
          property.title = `${name} — ${property.title}`;
        }
        lookedUp.push(property);
      }
    }

    // Combine: real properties from pass 1 + properties from per-name lookups.
    // Then dedupe by URL host+path stub. Cap listicles at 1 (kept as fallback).
    const merged: any[] = [];
    const seenUrls = new Set<string>();
    const pushUnique = (r: any) => {
      const key = (r.url || "").split("?")[0];
      if (!key || seenUrls.has(key)) return;
      seenUrls.add(key);
      merged.push(r);
    };
    for (const r of properties) pushUnique(r);
    for (const r of lookedUp) pushUnique(r);
    if (merged.length < max && listicles[0]) pushUnique(listicles[0]);
    filtered = merged.slice(0, max);
  } else {
    filtered = results.slice(0, max);
  }

  // Second-pass extract on the top 5 — more reliable text than the raw_content
  // field that comes back from search (which can be truncated).
  const topUrls = filtered.slice(0, 5).map((r) => r.url);
  const [photoUrls, extracted] = await Promise.all([
    Promise.all(filtered.map((res) => fetchOgImage(res.url))),
    tavilyExtract(tavily, topUrls),
  ]);

  const options: ResearchOption[] = filtered.map((res, i) => {
    const url = res.url as string;
    // Stitch together the best available text per result.
    const text = [
      res.title || "",
      res.content || "",
      extracted[url] || res.raw_content || "",
    ].join("\n").slice(0, 12_000);

    const price = parsePrice(text);
    return {
      kind: opts.kind,
      title: (res.title || url).slice(0, 140),
      summary: (res.content || "").slice(0, 280),
      url,
      source: shortDomain(url),
      photoUrl: photoUrls[i],
      priceUsd: price.lowest,
      priceNote: price.raw,
      roomTypes: opts.kind === "STAY" ? parseRoomTypes(text) : [],
      availability: parseAvailability(text),
      dates: parseDates(text),
      rating: parseRating(text),
    };
  });

  return { options, note: null, query, extractedTexts: extracted };
}
