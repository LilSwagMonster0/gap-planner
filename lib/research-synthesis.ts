// Research synthesis — takes raw Tavily candidates + their extracted page
// text and asks Claude to read each one carefully, then return curated card
// data: a one-line pitch, 3–5 highlights, 0–2 concerns, a "best for" phrase,
// and a clean price summary. The output replaces the dumb snippet-link cards.
//
// Auth: prefers Anthropic SDK (Haiku 4.5 — fast). Falls back to Claude Code
// CLI subprocess (the owner's Pro Max — free, slower). If neither is available
// we return null and the caller renders the un-synthesized cards.

import { runClaudeCliTurn } from "./agents/cli-runner";
import { resolveAuth, getAnthropicSDK } from "./agents/anthropic-client";
import { ResearchOption, PickKind, DateRange } from "./research";

export interface SynthesizedOption extends ResearchOption {
  pitch: string;          // ONE punchy sentence
  highlights: string[];   // 3-5 bullets
  concerns: string[];     // 0-2 bullets
  bestFor: string;        // one phrase
  priceSummary: string;   // free-form clean string
  synthesized: true;
}

export async function synthesizeOptions(opts: {
  kind: PickKind;
  locationName: string;
  dates?: DateRange;
  userQuery: string;
  candidates: ResearchOption[];
  extractedTexts: Record<string, string>;
}): Promise<{ options: SynthesizedOption[] | null; note: string | null; ms: number }> {
  const t0 = Date.now();
  if (!opts.candidates.length) return { options: [], note: null, ms: 0 };

  const auth = resolveAuth();
  if (auth.mode === "unavailable") {
    return { options: null, note: "Synthesis unavailable: no Anthropic auth.", ms: 0 };
  }

  const prompt = buildPrompt(opts);
  let raw: string | null = null;
  try {
    raw = auth.mode === "sdk"
      ? await runViaSdk(prompt)
      : await runViaCli(prompt);
  } catch (e: any) {
    return { options: null, note: `Synthesis error: ${e?.message || e}`, ms: Date.now() - t0 };
  }
  if (!raw) {
    return { options: null, note: "Synthesis returned empty.", ms: Date.now() - t0 };
  }

  const parsed = parseSynthesisJSON(raw, opts.candidates);
  if (!parsed) {
    return { options: null, note: "Synthesis JSON parse failed.", ms: Date.now() - t0 };
  }
  return { options: parsed, note: null, ms: Date.now() - t0 };
}

// ─── Prompt ──────────────────────────────────────────────────────────────
function buildPrompt(opts: {
  kind: PickKind;
  locationName: string;
  dates?: DateRange;
  userQuery: string;
  candidates: ResearchOption[];
  extractedTexts: Record<string, string>;
}): string {
  const datesStr = opts.dates?.start
    ? ` for ${opts.dates.start}${opts.dates.end ? ` to ${opts.dates.end}` : ""}`
    : "";
  const kindWord = ({ STAY: "stay", TRANSIT: "transit option", FOOD: "food spot", ACTIVITY: "activity" } as const)[opts.kind];

  const blocks = opts.candidates.map((c, i) => {
    const text = (opts.extractedTexts[c.url] || c.summary || "").slice(0, 3500);
    return `[${i + 1}] ${c.title}
URL: ${c.url}
Source: ${c.source}
Snippet: ${c.summary?.slice(0, 240) || "—"}
Hint price: ${c.priceUsd ? `$${c.priceUsd}` : "unknown"}${c.priceNote ? ` (${c.priceNote})` : ""}
Hint rooms: ${c.roomTypes.join(", ") || "—"}
Page text:
${text}
=====`;
  }).join("\n\n");

  return `You are Sol's research synthesizer for a gap-year planner. the owner (18, solo backpacker, $50/day budget) is researching ${kindWord}s in ${opts.locationName}${datesStr}.

He asked: "${opts.userQuery || "(no specific query — general)"}"

I extracted text from ${opts.candidates.length} candidate web pages below. Read each one carefully, like a friend who actually knows what matters to a backpacker. For each candidate, write a curated card.

Return a JSON array with EXACTLY ${opts.candidates.length} objects, IN THE SAME ORDER as the candidates listed below. Each object MUST have these keys:

{
  "name": "clean property/place/route name (no marketing fluff, no '—' separators)",
  "pitch": "ONE punchy sentence (≤ 22 words) on why this might fit the owner",
  "priceSummary": "short price string with currency + unit, e.g. '$14/night dorm, $48 private' or 'from $24/person' or 'unknown — check site'",
  "highlights": ["3-5 short bullets — concrete facts FROM the page (location, vibe, amenities, hours, what's included). NO generic fluff."],
  "concerns": ["0-2 short bullets — real gotchas (booked solid, deposit needed, far from center, sketchy reviews). Empty array if none."],
  "bestFor": "ONE short phrase — the kind of traveler this fits (e.g. 'solo backpackers wanting nightlife', 'budget couples')"
}

Hard rules:
- Output ONLY the JSON array. No preamble, no markdown fences, no commentary after.
- If a page text is empty/useless, still output an object — set pitch to "Couldn't extract enough info" and highlights to ["See source page"].
- Keep bullets ≤ 14 words each.
- Use \\n free-form inside strings is FINE; do NOT escape unicode.
- DO NOT invent prices or facts not in the page text.

CANDIDATES:
${blocks}`;
}

// ─── SDK path (fast, Haiku) ──────────────────────────────────────────────
async function runViaSdk(prompt: string): Promise<string | null> {
  const sdk = getAnthropicSDK();
  const resp = await sdk.messages.create({
    model: "claude-haiku-4-5",
    max_tokens: 4096,
    system: "You are a JSON-emitting research synthesizer. Output ONLY a valid JSON array — no preamble, no markdown fences, no trailing commentary.",
    messages: [{ role: "user", content: prompt }],
  });
  const block = resp.content.find((b: any) => b.type === "text") as any;
  return block?.text || null;
}

// ─── CLI path (slow, Pro Max subscription) ───────────────────────────────
async function runViaCli(prompt: string): Promise<string | null> {
  let buffer = "";
  for await (const ev of runClaudeCliTurn({
    prompt,
    systemPrompt: "You are a JSON-emitting research synthesizer. Output ONLY a valid JSON array — no preamble, no markdown fences, no trailing commentary.",
    maxTurnSeconds: 180,
    // Silent JSON emitter, no persona — no voice contract, no [now] line.
    speaks: false,
  })) {
    if (ev.type === "text" && ev.text) buffer += ev.text;
    if (ev.type === "error") return buffer || null;
  }
  return buffer;
}

// ─── Parse ───────────────────────────────────────────────────────────────
function parseSynthesisJSON(text: string, candidates: ResearchOption[]): SynthesizedOption[] | null {
  let t = text.trim();
  // Strip code fences if model added them anyway.
  t = t.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
  // Find the outermost array.
  const start = t.indexOf("[");
  const end = t.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  const json = t.slice(start, end + 1);

  let parsed: any;
  try { parsed = JSON.parse(json); }
  catch {
    // Try a lenient fix: trim trailing commas inside arrays/objects.
    const repaired = json.replace(/,\s*([}\]])/g, "$1");
    try { parsed = JSON.parse(repaired); } catch { return null; }
  }
  if (!Array.isArray(parsed)) return null;

  return candidates.map((c, i): SynthesizedOption => {
    const s = parsed[i] || {};
    const name = typeof s.name === "string" && s.name.trim() ? s.name.trim() : c.title;
    const priceSummary = typeof s.priceSummary === "string" && s.priceSummary.trim()
      ? s.priceSummary.trim()
      : (c.priceNote || (c.priceUsd ? `~$${c.priceUsd}` : "—"));
    return {
      ...c,
      title: name,
      pitch: typeof s.pitch === "string" ? s.pitch.trim() : "",
      priceSummary,
      highlights: Array.isArray(s.highlights)
        ? s.highlights.filter((x: any) => typeof x === "string" && x.trim()).slice(0, 5)
        : [],
      concerns: Array.isArray(s.concerns)
        ? s.concerns.filter((x: any) => typeof x === "string" && x.trim()).slice(0, 2)
        : [],
      bestFor: typeof s.bestFor === "string" ? s.bestFor.trim() : "",
      synthesized: true,
    };
  });
}
