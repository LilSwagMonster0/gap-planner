// Scout — research subagent. Async generator so its tool calls can stream
// up through Compass to the UI as nested events.
import Anthropic from "@anthropic-ai/sdk";
import { scoutSystem } from "./prompts";
import { resolveAuth, getAnthropicSDK } from "./anthropic-client";
import { runClaudeCliTurn } from "./cli-runner";
import { brainPreflight, brainBump, selfPacket } from "./brain-bridge";

// Research-protocol addendum appended to the system prompt on the SDK path.
// Instructs Scout to actually research rather than skim snippets.
const RESEARCH_PROTOCOL = `

---

RESEARCH PROTOCOL — follow this, every time:
1. PLAN first. Before the first search, list 2–4 sub-questions the answer requires.
2. BROAD then NARROW. First search is intentionally wide ("Brazil visa requirements US citizen 2025"). Follow-up searches drill into the gaps the broad pass leaves.
3. READ primary sources. For visa rules, entry requirements, official fees, and health mandates: identify the 1–3 most authoritative URLs (official government site, consulate page, IATA Travel Centre) and call fetch_page on them. Snippets lie. Official pages have the real number.
4. CROSS-CHECK conflicts. If two sources disagree on a fee, duration, or requirement, flag it explicitly and use the official source. Never silently pick the more convenient one.
5. CITE EVERYTHING. Every substantive claim gets a [1]-style inline marker. Sources list at the end, numbered, with URLs. For visa/prices, include the retrieval date or page date if visible.
6. OFFICIAL-SOURCE RULE for visa + entry: the final answer must link the official government or consulate page, not a travel-blog summary of it. Always append: "Verify with the consulate at <official URL> before booking."
7. SYNTHESIZE tight. 1–3 paragraphs or a bullet list. Compass integrates this — don't pad.`;

// Layer the self_packet identity envelope on top of the persona for the
// SDK path so Scout sees the same identity sandwich every other Sol
// surface gets. cli-runner.ts already prepends identity on the CLI path;
// don't double-stack there. Replaces the old hand-copied sol-identity.ts
// (spinefix).
async function _withIdentity(persona: string): Promise<{ system: string; live: string }> {
  const packet = await selfPacket("scout", { tools: "full" });
  const system = packet.static
    ? `${packet.static}\n\n---\n\n## Your persona for this turn\n\n${persona}`
    : persona;
  return { system, live: packet.live };
}

export type ScoutEvent =
  | { type: "text"; text: string }
  | { type: "tool"; tool: { id: string; name: string; input: unknown; output?: unknown; status: "running" | "ok" | "error" } }
  | { type: "done"; finalText: string; sources: string[] }
  | { type: "error"; error: string };

export async function* runScoutStream(question: string, scope?: string): AsyncGenerator<ScoutEvent> {
  const auth = resolveAuth();
  if (auth.mode === "unavailable") {
    yield { type: "error", error: "Scout: " + (auth.instructions || auth.message) };
    return;
  }

  // Brain preflight — best-effort, 3s timeout. Compose blocks into the
  // question (scope is wrapped at the SDK layer into "[scope: ...]"
  // so we don't stuff multi-line blocks there). Failure returns empty
  // blocks and the scout falls back to its base prompt.
  const brain = await brainPreflight(question, "gap_planner_scout");
  const prefix = [brain.ruleBlock, brain.factBlock].filter(Boolean).join("\n\n");
  const wrappedQuestion = prefix ? `${prefix}\n\n${question}` : question;

  if (auth.mode === "sdk") {
    yield* runScoutSDK(wrappedQuestion, scope);
  } else {
    yield* runScoutCLI(wrappedQuestion, scope);
  }

  if (brain.loadedIds.length > 0) {
    void brainBump(brain.loadedIds);
  }
}

const SCOUT_TOOLS: Anthropic.Tool[] = [
  {
    name: "web_search",
    description: "Search the web. Returns top results with title, snippet, URL, and an AI-synthesized answer. Use for broad discovery; follow up with fetch_page to read authoritative sources fully.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" }, max_results: { type: "number" } },
      required: ["query"],
    },
  },
  {
    name: "fetch_page",
    description: "Retrieve the full readable text of a specific URL. Use this on official government pages, consulate sites, and primary sources after web_search identifies them — snippets are often incomplete or stale. Returns up to ~8000 chars of page text.",
    input_schema: {
      type: "object",
      properties: { url: { type: "string", description: "The URL to fetch and extract text from." } },
      required: ["url"],
    },
  },
  {
    name: "weather_lookup",
    description: "Open-Meteo historical climate. Pass lat/lng/month (1-12). Returns avg temp + precip for that month.",
    input_schema: {
      type: "object",
      properties: { lat: { type: "number" }, lng: { type: "number" }, month: { type: "number" } },
      required: ["lat", "lng", "month"],
    },
  },
  {
    name: "currency_convert",
    description: "Frankfurter rates. Pass from/to ISO codes; returns rate.",
    input_schema: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" } },
      required: ["from", "to"],
    },
  },
];

async function* runScoutSDK(question: string, scope?: string): AsyncGenerator<ScoutEvent> {
  const client = getAnthropicSDK();
  const userPrompt = scope ? `[scope: ${scope}]\n\n${question}` : question;
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: userPrompt }];
  const sources: string[] = [];

  // Fetched once, not per-round — self_packet is now a network call, and
  // the identity envelope doesn't change mid-turn.
  const { system: identitySystem } = await _withIdentity(scoutSystem());
  const systemPrompt = identitySystem + RESEARCH_PROTOCOL;

  for (let round = 0; round < 8; round++) {
    let assembled = "";
    const stream = client.messages.stream({
      model: "claude-sonnet-4-6",
      max_tokens: 4000,
      system: systemPrompt,
      tools: SCOUT_TOOLS,
      messages,
    });

    for await (const ev of stream) {
      if (ev.type === "content_block_start" && ev.content_block.type === "tool_use") {
        yield {
          type: "tool",
          tool: { id: ev.content_block.id, name: ev.content_block.name, input: {}, status: "running" },
        };
      } else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        assembled += ev.delta.text;
        yield { type: "text", text: ev.delta.text };
      }
    }

    const finalMsg = await stream.finalMessage();

    if (finalMsg.stop_reason === "end_turn") {
      yield { type: "done", finalText: assembled, sources };
      return;
    }

    if (finalMsg.stop_reason === "tool_use") {
      messages.push({ role: "assistant", content: finalMsg.content });
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of finalMsg.content) {
        if (block.type !== "tool_use") continue;
        try {
          const out = await runScoutTool(block.name, block.input as any, sources);
          yield {
            type: "tool",
            tool: { id: block.id, name: block.name, input: block.input, output: out, status: "ok" },
          };
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out) });
        } catch (e: any) {
          yield {
            type: "tool",
            tool: { id: block.id, name: block.name, input: block.input, output: { error: String(e) }, status: "error" },
          };
          toolResults.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify({ error: String(e) }), is_error: true });
        }
      }
      messages.push({ role: "user", content: toolResults });
      continue;
    }
    break;
  }
  yield { type: "done", finalText: "Scout hit its tool-use cap.", sources };
}

async function* runScoutCLI(question: string, scope?: string): AsyncGenerator<ScoutEvent> {
  // CLI-mode Scout uses Claude Code's built-in WebSearch and WebFetch tools.
  // We don't get typed tool events, just final text — but the research
  // protocol is the same: plan sub-questions → broad search → fetch key
  // primary sources → cross-check conflicts → synthesize with citations.
  const userPrompt = scope ? `[scope: ${scope}]\n\n${question}` : question;
  let buffer = "";
  for await (const ev of runClaudeCliTurn({
    prompt: userPrompt,
    systemPrompt: scoutSystem() + "\n\nNote: Use your built-in WebSearch and WebFetch tools. Research protocol: (1) plan 2-4 sub-questions before searching, (2) start broad then narrow, (3) use WebFetch to read the most authoritative 1-3 URLs rather than trusting snippets, (4) cross-check conflicting claims, (5) for visa/entry rules and prices always cite the official government or consulate page. Cite every claim with [n] markers and list sources at the end.",
    maxTurnSeconds: 600,
    cap: "scout",
  })) {
    if (ev.type === "text" && ev.text) {
      buffer += ev.text;
      yield { type: "text", text: ev.text };
    } else if (ev.type === "error") {
      yield { type: "error", error: ev.error || "scout cli error" };
      return;
    }
  }
  yield { type: "done", finalText: buffer, sources: [] };
}

async function runScoutTool(name: string, input: any, sources: string[]): Promise<unknown> {
  if (name === "web_search") return webSearch(input.query, input.max_results || 8, sources);
  if (name === "fetch_page") return fetchPage(input.url, sources);
  if (name === "weather_lookup") return weatherLookup(input.lat, input.lng, input.month);
  if (name === "currency_convert") return currencyConvert(input.from, input.to);
  return { error: `unknown tool ${name}` };
}

async function webSearch(query: string, max: number, sources: string[]): Promise<unknown> {
  const tavily = process.env.TAVILY_API_KEY;
  if (tavily) {
    const r = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: tavily, query, max_results: max, search_depth: "advanced", include_answer: true }),
    });
    if (r.ok) {
      const data = await r.json();
      const results = (data.results || []).slice(0, max).map((x: any) => ({
        title: x.title, url: x.url, snippet: x.content?.slice(0, 400),
      }));
      results.forEach((r: any) => sources.push(r.url));
      return { answer: data.answer || null, results };
    }
  }
  return {
    results: [],
    note: "No web search API key configured (set TAVILY_API_KEY). Answer from general knowledge with explicit 'verify with official source' caveats.",
  };
}

async function fetchPage(url: string, sources: string[]): Promise<unknown> {
  const tavily = process.env.TAVILY_API_KEY;
  const MAX_CHARS = 8000;
  try {
    if (tavily) {
      const r = await fetch("https://api.tavily.com/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: tavily, urls: [url] }),
      });
      if (r.ok) {
        const data = await r.json();
        const raw: string = data.results?.[0]?.raw_content || "";
        if (raw.length > 0) {
          sources.push(url);
          return { url, text: raw.slice(0, MAX_CHARS), truncated: raw.length > MAX_CHARS };
        }
      }
    }
    // Fallback: plain fetch + strip HTML tags
    const resp = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 Scout/1.0" } });
    if (!resp.ok) return { error: `HTTP ${resp.status} fetching ${url}` };
    const html = await resp.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    sources.push(url);
    return { url, text: text.slice(0, MAX_CHARS), truncated: text.length > MAX_CHARS };
  } catch (e: any) {
    return { error: String(e?.message || e) };
  }
}

async function weatherLookup(lat: number, lng: number, month: number): Promise<unknown> {
  try {
    const r = await fetch(
      `https://climate-api.open-meteo.com/v1/climate?latitude=${lat}&longitude=${lng}&start_date=2000-01-01&end_date=2020-12-31&monthly=temperature_2m_mean,precipitation_sum&models=EC_Earth3P_HR`
    );
    if (!r.ok) return { error: `weather API ${r.status}` };
    const data = await r.json();
    return { climate_normals: { lat, lng, month_index: month - 1, summary: data.monthly || data } };
  } catch (e: any) {
    return { error: String(e?.message || e) };
  }
}

async function currencyConvert(from: string, to: string): Promise<unknown> {
  try {
    const r = await fetch(`https://api.frankfurter.app/latest?from=${from}&to=${to}`);
    if (!r.ok) return { error: `currency API ${r.status}` };
    const data = await r.json();
    return { rate: data.rates?.[to], date: data.date };
  } catch (e: any) {
    return { error: String(e?.message || e) };
  }
}

// Back-compat: old call sites that just want {text, sources}
export async function runScout(question: string, scope?: string): Promise<{ text: string; sources: string[] }> {
  let text = "";
  const sources: string[] = [];
  for await (const ev of runScoutStream(question, scope)) {
    if (ev.type === "text") text += ev.text;
    if (ev.type === "done") {
      return { text: ev.finalText || text, sources: ev.sources };
    }
    if (ev.type === "error") return { text: ev.error, sources };
  }
  return { text, sources };
}
