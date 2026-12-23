import Anthropic from "@anthropic-ai/sdk";
import { compassSystem, CLI_TOOL_PROTOCOL } from "./prompts";
import { COMPASS_TOOLS, runCompassTool, runCompassToolStream } from "./tools";
import { loadCompassContext, loadMemberContext } from "./memory";
import { resolveAuth, getAnthropicSDK } from "./anthropic-client";
import { runClaudeCliTurn, type CliEvent } from "./cli-runner";
import { brainPreflight, brainBump, selfPacket } from "./brain-bridge";
import { buildNeedsAuditBlock } from "./needs-engine";
import { buildRouteAuditBlock } from "./route-geometry";
import { buildActivityPicksBlock } from "./activity-scout";
import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

// Layer the self_packet identity envelope (canonical Sol voice+rules) on
// top of the persona overlay so the SDK path gives Compass the same
// identity sandwich the CLI path already gets (via cli-runner.ts).
// Replaces the old hand-copied sol-identity.ts (spinefix).
async function _withIdentity(persona: string): Promise<{ system: string; live: string }> {
  const packet = await selfPacket("compass", { tools: "full" });
  const system = packet.static
    ? `${packet.static}\n\n---\n\n## Your persona for this turn\n\n${persona}`
    : persona;
  return { system, live: packet.live };
}

// Derive a friendly display name from an invite email local-part
// ("alex.kim@example.com" → "Alex"). Compass confirms/refines the real name and
// stores it in member:<email> memory over time.
function deriveMemberName(email: string): string {
  const local = (email.split("@")[0] || email).split(/[._+-]/)[0] || email;
  return local.charAt(0).toUpperCase() + local.slice(1);
}

export interface ToolEvent {
  id: string;
  name: string;
  input: unknown;
  output?: unknown;
  status: "running" | "ok" | "error";
}

export interface CompassEvent {
  type: "auth" | "thinking" | "text" | "tool" | "sub_event" | "done" | "error";
  text?: string;
  tool?: ToolEvent;
  parentToolId?: string;            // for sub_event
  subAgent?: "scout" | "sky";       // for sub_event
  subEvent?: any;                   // ScoutEvent | SkyEvent
  authStatus?: { mode: string; message: string; instructions?: string };
  error?: string;
  sideEffects?: Array<{ kind: "location" | "edge" | "task"; id?: string }>;
}

// ─── concurrent tool dispatch ───────────────────────────────────────────────
type PendingTool = { id: string; name: string; input: unknown };
type SideEffectList = Array<{ kind: "location" | "edge" | "task"; id?: string }>;

// Merge several async generators into ONE, yielding each value the instant it
// arrives (not round-robin). This is what lets concurrent sub-agent event
// streams interleave into Compass's single output stream — they render fine
// because the UI keys every sub_event by parentToolId. Closes any stragglers
// if the consumer stops early (e.g. abort).
async function* mergeAsyncGenerators<T>(gens: AsyncGenerator<T>[]): AsyncGenerator<T> {
  if (gens.length <= 1) { if (gens[0]) yield* gens[0]; return; }
  const its = gens.map((g) => g[Symbol.asyncIterator]());
  const step = (it: AsyncIterator<T>, i: number) => it.next().then((res) => ({ i, res }));
  const pending = new Map<number, Promise<{ i: number; res: IteratorResult<T> }>>();
  its.forEach((it, i) => pending.set(i, step(it, i)));
  try {
    while (pending.size > 0) {
      const { i, res } = await Promise.race(pending.values());
      if (res.done) {
        pending.delete(i);
      } else {
        yield res.value;
        pending.set(i, step(its[i], i));
      }
    }
  } finally {
    for (const i of pending.keys()) void its[i].return?.(undefined as any);
  }
}

// Execute a turn's tool calls. Research sub-agents (query_scout / query_sky)
// run CONCURRENTLY — they're slow, read-only against our DB, and their live
// events interleave cleanly (UI keys sub_event by parentToolId). Plain tools
// (which mutate SQLite) run in a single sequential lane, so there's never more
// than one writer at a time. Yields UI events as they arrive; `record` hands
// each tool's output back to the caller to format into its tool_result.
async function* runToolsConcurrently(
  toolUses: PendingTool[],
  sessionId: string,
  // Lowercased co-pilot email, or null for owner (the owner). Threaded into the
  // memory tools so a member can't read/write the owner's owner-private memory.
  memberEmail: string | null,
  sideEffects: SideEffectList,
  record: (tu: PendingTool, output: unknown, isError: boolean) => void,
): AsyncGenerator<CompassEvent> {
  const isResearch = (n: string) => n === "query_scout" || n === "query_sky";

  async function* runOne(tu: PendingTool): AsyncGenerator<CompassEvent> {
    try {
      if (isResearch(tu.name)) {
        let finalResult: unknown = null;
        for await (const sub of runCompassToolStream(tu.name, tu.input as any, sessionId, memberEmail)) {
          if (sub.type === "sub") {
            yield { type: "sub_event", parentToolId: tu.id, subAgent: sub.agent, subEvent: sub.event };
          } else if (sub.type === "result") {
            finalResult = sub.result;
            if (sub.sideEffect) sideEffects.push(sub.sideEffect);
          }
        }
        yield { type: "tool", tool: { id: tu.id, name: tu.name, input: tu.input, output: finalResult, status: "ok" } };
        record(tu, finalResult, false);
      } else {
        const { result, sideEffect } = await runCompassTool(tu.name, tu.input as any, sessionId, memberEmail);
        if (sideEffect) sideEffects.push(sideEffect);
        yield { type: "tool", tool: { id: tu.id, name: tu.name, input: tu.input, output: result, status: "ok" } };
        record(tu, result, false);
      }
    } catch (e: any) {
      const msg = String(e?.message || e);
      yield { type: "tool", tool: { id: tu.id, name: tu.name, input: tu.input, output: { error: msg }, status: "error" } };
      record(tu, { error: msg }, true);
    }
  }

  const gens: AsyncGenerator<CompassEvent>[] = [];
  const plainLane: PendingTool[] = [];
  for (const tu of toolUses) {
    if (isResearch(tu.name)) gens.push(runOne(tu));
    else plainLane.push(tu);
  }
  // All mutating tools share one lane so they execute in order, one at a time.
  if (plainLane.length > 0) {
    gens.push((async function* () { for (const tu of plainLane) yield* runOne(tu); })());
  }
  yield* mergeAsyncGenerators(gens);
}

export async function* runCompass(opts: {
  sessionId: string;
  userMessage: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  signal?: AbortSignal;
  // Set when a trip co-pilot (friend) is talking, resolved from their
  // gp_member cookie. Null/undefined = the owner (owner).
  member?: { email: string | null; id: string | null } | null;
}): AsyncGenerator<CompassEvent> {
  const auth = resolveAuth();
  yield {
    type: "auth",
    authStatus: { mode: auth.mode, message: auth.message, instructions: auth.instructions },
  };

  if (auth.mode === "unavailable") {
    yield { type: "error", error: auth.instructions || auth.message };
    return;
  }

  // Auto-load fresh plan summary + memory context as system grounding so the
  // agent doesn't have to spend its first tool call on get_plan_summary every
  // time. This is appended to the system prompt for the turn.
  const trip = await getActiveTrip();
  // Member (co-pilot) turns must NOT load the owner's owner-private `user`
  // memory — only owner turns do. `!opts.member?.email` mirrors the member
  // check below (a truthy member email = a friend is talking). Members still
  // get trip + session context, plus their own member:<email> bucket loaded
  // separately just below.
  const ctx = await loadCompassContext(opts.sessionId, {
    includeUser: !opts.member?.email,
  });
  const planSummary = await getPlanSummaryString();
  const tripBlock = await getThisTripBlock();

  // WHO YOU'RE TALKING TO — for trip co-pilots (friends the owner invited via
  // /join), thread their identity + per-person memory so Compass addresses
  // them directly and remembers them, instead of assuming every visitor is
  // the owner. Owner turns (no member cookie) keep the owner-centric framing.
  const _memberEmail = opts.member?.email ? opts.member.email.toLowerCase() : null;
  const _memberName = _memberEmail ? deriveMemberName(_memberEmail) : null;
  const _memberMem = _memberEmail ? await loadMemberContext(_memberEmail) : "";
  const whoBlock = _memberEmail
    ? `[WHO YOU'RE TALKING TO]\nThis turn is from ${_memberName} <${_memberEmail}> — a trip co-pilot the owner invited to help plan, NOT the owner himself. Speak to ${_memberName} directly ("you" / their name); never address them as if they were the owner. They have edit access to THIS trip only. When you learn something durable about them (their travel dates, budget, which legs they're joining, must-dos, dietary or travel constraints), persist it with write_memory using namespace "member:${_memberEmail}" so you remember them next session. What you already know about them is in [ABOUT THIS PERSON] below (empty = first time you've met).`
    : `[WHO YOU'RE TALKING TO]\nThis is the owner, the trip owner.`;

  // Brain bridge — load Sol's standing rules + semantic-recall facts. ONLY
  // for the primary (Sol-integrated) trip — gap year. Side trips like a
  // summer-with-buddies plan skip this so the owner's gap-year telegram /
  // session history doesn't bleed in. Best-effort with a 3s timeout;
  // failure returns empty blocks. NEVER awaits beyond the timeout.
  const brain = trip.isPrimary
    ? await brainPreflight(opts.userMessage, "gap_planner_compass")
    : { ruleBlock: "", factBlock: "", sessionBlock: "", actionBlock: "", liveBlock: "", loadedIds: [], turnId: "" };

  const groundingParts = [
    tripBlock,
    "",
    "[CURRENT PLAN — auto-loaded each turn]",
    planSummary,
    "",
    ctx ? `[PERSISTENT MEMORY]\n${ctx}` : "",
    _memberMem,
  ];
  if (brain.ruleBlock) groundingParts.unshift(brain.ruleBlock, "");
  // Unified-brain blocks: distilled past sessions + actions + live
  // cross-surface context (e.g. what the owner just told Sol on Telegram
  // a few minutes ago). Highest priority context for THIS turn.
  if (brain.liveBlock) groundingParts.unshift(brain.liveBlock, "");
  if (brain.sessionBlock) groundingParts.unshift(brain.sessionBlock, "");
  if (brain.actionBlock) groundingParts.unshift(brain.actionBlock, "");
  // Identity sits at the very top so the model can't miss who it's addressing.
  groundingParts.unshift(whoBlock, "");
  const grounding = groundingParts.filter(Boolean).join("\n");

  // Prepend fact_block to the user message (visible to the model as
  // panel context). History stays untouched — only the live turn gets
  // the recalled facts.
  const wrappedUserMessage = brain.factBlock
    ? `${brain.factBlock}\n\n${opts.userMessage}`
    : opts.userMessage;
  const wrappedOpts = { ...opts, userMessage: wrappedUserMessage };

  if (auth.mode === "sdk") {
    yield* runCompassSDK(wrappedOpts, grounding, _memberEmail);
  } else {
    yield* runCompassCLI(wrappedOpts, grounding, _memberEmail);
  }

  // Fire-and-forget bump after the generator finishes. We don't await
  // — the caller is already consuming the generator, and a 2s bump
  // shouldn't tail the response.
  if (brain.loadedIds.length > 0) {
    void brainBump(brain.loadedIds);
  }
}

// ─── SDK path ──────────────────────────────────────────────────────────────
async function* runCompassSDK(
  opts: { sessionId: string; userMessage: string; history: Array<{ role: "user" | "assistant"; content: string }>; signal?: AbortSignal },
  grounding: string,
  // Lowercased co-pilot email, or null for owner (the owner). Threaded into the
  // memory tools so a member can't read/write the owner's owner-private memory.
  memberEmail: string | null,
): AsyncGenerator<CompassEvent> {
  const client = getAnthropicSDK();
  // Sandwich: self_packet STATIC → persona overlay → LIVE → grounding/auto-loaded context.
  const { system: identitySystem, live } = await _withIdentity(compassSystem());
  const system = identitySystem + (live ? `\n\n${live}` : "") + "\n\n" + grounding;

  const messages: Anthropic.MessageParam[] = [
    ...opts.history.map((h): Anthropic.MessageParam => ({ role: h.role, content: h.content })),
    { role: "user", content: opts.userMessage },
  ];

  const sideEffects: Array<{ kind: "location" | "edge" | "task"; id?: string }> = [];

  // Full Opus 4.7 capability: large thinking budget so it can reason between
  // tools, big max_tokens so it can complete a multi-stop tour in one turn,
  // generous round limit so multi-tool agentic flows aren't truncated, and
  // the interleaved-thinking beta so the model can think between tool calls
  // (matters for the truth-in-actions discipline — model can verify a
  // tool_result before deciding what to say next).
  for (let round = 0; round < 24; round++) {
    if (opts.signal?.aborted) { yield { type: "done", sideEffects }; return; }
    let assembledText = "";
    let assembledThinking = "";

    const stream = client.messages.stream(
      {
        model: "claude-opus-4-7",
        max_tokens: 24000,
        thinking: { type: "enabled", budget_tokens: 14000 },
        system,
        tools: COMPASS_TOOLS,
        messages,
      },
      {
        headers: { "anthropic-beta": "interleaved-thinking-2025-05-14" },
        signal: opts.signal,
      },
    );

    for await (const ev of stream) {
      if (ev.type === "content_block_start") {
        if (ev.content_block.type === "tool_use") {
          yield {
            type: "tool",
            tool: { id: ev.content_block.id, name: ev.content_block.name, input: {}, status: "running" },
          };
        } else if (ev.content_block.type === "thinking") {
          // Initialize a thinking stream — content arrives in deltas below.
          yield { type: "thinking", text: "" };
        }
      } else if (ev.type === "content_block_delta") {
        if (ev.delta.type === "text_delta") {
          assembledText += ev.delta.text;
          yield { type: "text", text: ev.delta.text };
        } else if (ev.delta.type === "thinking_delta") {
          assembledThinking += ev.delta.thinking;
          yield { type: "thinking", text: ev.delta.thinking };
        }
      }
    }

    const finalMsg = await stream.finalMessage();

    if (finalMsg.stop_reason === "end_turn") {
      yield { type: "done", sideEffects };
      return;
    }

    if (finalMsg.stop_reason === "tool_use") {
      messages.push({ role: "assistant", content: finalMsg.content });
      const toolUses = finalMsg.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");

      // Research sub-agents run concurrently; plain tools stay serialized.
      const outputs = new Map<string, unknown>();
      const errored = new Set<string>();
      yield* runToolsConcurrently(
        toolUses.map((tu) => ({ id: tu.id, name: tu.name, input: tu.input })),
        opts.sessionId,
        memberEmail,
        sideEffects,
        (tu, output, isError) => { outputs.set(tu.id, output); if (isError) errored.add(tu.id); },
      );
      const toolResults: Anthropic.ToolResultBlockParam[] = toolUses.map((tu) => ({
        type: "tool_result",
        tool_use_id: tu.id,
        content: JSON.stringify(outputs.get(tu.id)).slice(0, 60_000),
        ...(errored.has(tu.id) ? { is_error: true } : {}),
      }));
      messages.push({ role: "user", content: toolResults });
      continue;
    }
    break;
  }

  yield { type: "done", sideEffects };
}

// ─── CLI path ──────────────────────────────────────────────────────────────
async function* runCompassCLI(
  opts: { sessionId: string; userMessage: string; history: Array<{ role: "user" | "assistant"; content: string }>; signal?: AbortSignal },
  grounding: string,
  // Lowercased co-pilot email, or null for owner (the owner). Threaded into the
  // memory tools so a member can't read/write the owner's owner-private memory.
  memberEmail: string | null,
): AsyncGenerator<CompassEvent> {
  const system = compassSystem() + "\n\n" + CLI_TOOL_PROTOCOL + "\n\n" + grounding;

  // Compose a single concatenated turn-prompt encoding history.
  const historyChunk =
    opts.history.length === 0
      ? ""
      : "[RECENT CONVERSATION — for context only]\n" +
        opts.history.slice(-10).map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n") +
        "\n[END HISTORY]\n\n";

  let prompt = `${historyChunk}USER: ${opts.userMessage}`;
  const sideEffects: Array<{ kind: "location" | "edge" | "task"; id?: string }> = [];

  // Match the SDK round budget so a multi-stop tour doesn't truncate.
  for (let turn = 0; turn < 16; turn++) {
    if (opts.signal?.aborted) { yield { type: "done", sideEffects }; return; }
    let pendingTools: Array<{ id: string; name: string; input: unknown }> = [];

    for await (const ev of runClaudeCliTurn({ prompt, systemPrompt: system, maxTurnSeconds: 600, signal: opts.signal, cap: "compass" })) {
      if (ev.type === "text" && ev.text) {
        yield { type: "text", text: ev.text };
      } else if (ev.type === "thinking" && ev.text) {
        yield { type: "thinking", text: ev.text };
      } else if (ev.type === "tool_intent" && ev.tool) {
        pendingTools.push(ev.tool);
        yield {
          type: "tool",
          tool: { id: ev.tool.id, name: ev.tool.name, input: ev.tool.input, status: "running" },
        };
      } else if (ev.type === "error") {
        yield { type: "error", error: ev.error || "cli error" };
        return;
      }
    }

    if (pendingTools.length === 0) {
      yield { type: "done", sideEffects };
      return;
    }

    // Execute tools (research sub-agents concurrently, plain tools serialized),
    // stream sub-events live, then build the follow-up prompt.
    const outputs = new Map<string, unknown>();
    yield* runToolsConcurrently(
      pendingTools,
      opts.sessionId,
      memberEmail,
      sideEffects,
      (tu, output) => { outputs.set(tu.id, output); },
    );
    const toolResults = pendingTools.map(
      (tu) => `<<<TOOL_RESULT id="${tu.id}">>>${JSON.stringify(outputs.get(tu.id)).slice(0, 30_000)}<<<END>>>`,
    );

    // Continue the conversation with results — model resumes from there.
    prompt =
      `${prompt}\n\n` +
      toolResults.join("\n") +
      "\n\nNow continue. If you have more tools to call, use the same protocol; otherwise give the owner your final reply.";
  }

  yield { type: "done", sideEffects };
}

// ─── this-trip grounding ──────────────────────────────────────────────────
// Tells Compass which trip it's currently working on. The system prompt is
// trip-agnostic; this block carries the active trip's name, dates, budget,
// and the original notes the owner pasted (if any). Without this, Compass
// would default-think gap-year because that's the trip it knows best from
// memory — which is the leak the owner reported.
async function getThisTripBlock(): Promise<string> {
  const trip = await getActiveTrip();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const days = Math.max(
    1,
    Math.round((trip.endDate.getTime() - trip.startDate.getTime()) / 86_400_000),
  );
  const budgetLine = trip.budgetUsd != null
    ? `$${trip.budgetUsd.toLocaleString()} target`
    : "no budget set";
  const lines = [
    "[THIS TRIP — authoritative for this conversation]",
    `Name: ${trip.name}`,
    `Dates: ${fmt(trip.startDate)} → ${fmt(trip.endDate)} (${days} days)`,
    `Budget: ${budgetLine}`,
  ];
  if (trip.notes) {
    lines.push(`Editorial notes: ${trip.notes.slice(0, 500)}`);
  }
  if (trip.seedNotes) {
    lines.push("");
    lines.push("Original plans the owner pasted at trip creation:");
    lines.push(trip.seedNotes);
  }
  lines.push("");
  lines.push(
    "Important: this is the ONLY trip you're working on right now. If you " +
    "know about other trips the owner is planning (gap year, etc.), do not " +
    "conflate them — apply your reasoning only to the trip described above.",
  );
  return lines.join("\n");
}

// ─── plan summary (auto-grounding) ────────────────────────────────────────
//
// This is the LIVE PLAN DOC. It's regenerated fresh from the database at the
// start of every Compass turn and injected into the system prompt as the
// authoritative current state. Compass should read this and act — never call
// get_plan_summary as a tool unless it needs raw structured data this view
// omits (rare).
async function getPlanSummaryString(): Promise<string> {
  const trip = await getActiveTrip();

  const [locations, edges, tasks] = await Promise.all([
    prisma.location.findMany({
      where: { tripId: trip.id, status: { not: "DROPPED" } },
      orderBy: [{ parentId: "asc" }, { orderIndex: "asc" }],
    }),
    prisma.edge.findMany({ where: { tripId: trip.id } }),
    prisma.task.findMany({
      where: { tripId: trip.id, status: { in: ["TODO", "DOING", "BLOCKED"] } },
      orderBy: [{ priority: "asc" }, { dueDate: "asc" }],
    }),
  ]);

  const top = locations.filter((l) => !l.parentId);
  const subsByParent = new Map<string, typeof locations>();
  for (const l of locations) {
    if (l.parentId) {
      const arr = subsByParent.get(l.parentId) || [];
      arr.push(l);
      subsByParent.set(l.parentId, arr);
    }
  }
  const tasksByLocation = new Map<string, typeof tasks>();
  for (const t of tasks) {
    if (!t.locationId) continue;
    const arr = tasksByLocation.get(t.locationId) || [];
    arr.push(t);
    tasksByLocation.set(t.locationId, arr);
  }

  const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "?");
  const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString()}`;
  const nightsBetween = (a: Date | null, b: Date | null): number => {
    if (!a || !b) return 0;
    return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86_400_000));
  };

  const legBlocks = top.map((l, i) => {
    const subs = subsByParent.get(l.id) || [];
    const lines: string[] = [];
    const nights = nightsBetween(l.arrivalDate, l.departureDate);
    lines.push(
      `${i + 1}. ${l.name} (${l.countryCode}) [${l.status}] ${fmt(l.arrivalDate)}–${fmt(l.departureDate)}` +
      (nights > 0 ? ` · ${nights}n` : "") +
      ` · id=${l.id}`
    );

    // Budget predictions per leg
    const lodging = (l as any).predictedLodgingUsdPerNight as number | null;
    const daily = (l as any).predictedDailyUsd as number | null;
    if (lodging != null || daily != null) {
      const parts: string[] = [];
      if (lodging != null) parts.push(`lodging $${Math.round(lodging)}/n`);
      if (daily != null) parts.push(`daily $${Math.round(daily)}/d`);
      lines.push(`     budget: ${parts.join(" · ")}`);
    } else {
      lines.push(`     budget: ⚠ no lodging/daily prediction set`);
    }

    if (l.visaNote) lines.push(`     visa: ${l.visaNote.slice(0, 90)}`);
    if (l.weatherSummary) lines.push(`     weather: ${l.weatherSummary.slice(0, 90)}`);

    // Sub-cities
    if (subs.length > 0) {
      lines.push(`     cities (${subs.length}):`);
      for (const s of subs) {
        const sNights = nightsBetween(s.arrivalDate, s.departureDate);
        const sLodge = (s as any).predictedLodgingUsdPerNight as number | null;
        const sDaily = (s as any).predictedDailyUsd as number | null;
        const budgetBit = sLodge != null || sDaily != null
          ? ` · ${sLodge != null ? `$${Math.round(sLodge)}/n` : ""}${sDaily != null ? ` $${Math.round(sDaily)}/d` : ""}`
          : "";
        lines.push(
          `       - ${s.name} ${fmt(s.arrivalDate)}–${fmt(s.departureDate)}${sNights ? ` (${sNights}n)` : ""}${budgetBit} · id=${s.id}`
        );
      }
    } else {
      lines.push(`     cities: (none yet — consider add_location with parent_id="${l.id}")`);
    }

    // Tasks pinned to this leg or any sub
    const legTaskCount =
      (tasksByLocation.get(l.id)?.length || 0) +
      subs.reduce((acc, s) => acc + (tasksByLocation.get(s.id)?.length || 0), 0);
    if (legTaskCount > 0) lines.push(`     open tasks here: ${legTaskCount}`);

    return lines.join("\n");
  });

  // Edges: organize by leg-pair so model can quickly check "what transit do I have between A and B?"
  const edgeLines: string[] = [];
  const locById = new Map(locations.map((l) => [l.id, l]));
  for (const e of edges) {
    const f = locById.get(e.fromLocationId);
    const t = locById.get(e.toLocationId);
    if (!f || !t) continue;
    let modes: any[] = [];
    try { modes = JSON.parse(e.modes || "[]"); } catch {}
    const preferred = e.preferredMode
      ? modes.find((m) => m.mode === e.preferredMode)
      : modes[0];
    const modeLabel = preferred
      ? `${preferred.mode}${preferred.durationHrs ? ` ${preferred.durationHrs}h` : ""}${preferred.costUsd != null ? ` $${preferred.costUsd}` : " (no $)"}`
      : "(no modes!)";
    const booked = e.bookingStatus === "BOOKED" ? " ⚑BOOKED" : "";
    edgeLines.push(`  ${f.name} → ${t.name}: ${modeLabel}${booked} · id=${e.id}`);
  }
  const edgesBlock = edgeLines.length > 0
    ? `Edges (${edges.length}):\n${edgeLines.join("\n")}`
    : `Edges: (none — every consecutive leg should have add_edge)`;

  // Open tasks — top 12 by priority
  const openTaskLines = tasks.slice(0, 12).map((t) => {
    const due = t.dueDate ? ` due ${fmt(t.dueDate)}` : "";
    const where = t.locationId ? ` @${(locById.get(t.locationId)?.name) || "?"}` : "";
    const cost = (t as any).costEstimateUsd != null ? ` ~$${(t as any).costEstimateUsd}` : "";
    return `  [${t.priority}/${t.status}] ${t.category}: ${t.title}${where}${due}${cost}`;
  });
  const tasksBlock = openTaskLines.length > 0
    ? `Open tasks (${tasks.length}):\n${openTaskLines.join("\n")}`
    : `Open tasks: 0`;

  // Budget snapshot
  let budgetBlock = "";
  try {
    const { computeBudget } = await import("@/lib/budget");
    const [predict, fullPredict, known] = await Promise.all([
      computeBudget("predict"),
      computeBudget("full_predict"),
      computeBudget("known"),
    ]);
    const target = trip.budgetUsd;
    const lines = [
      `Budget — known ${fmtUsd(known.totalUsd)} · predict ${fmtUsd(predict.totalUsd)} · full_predict ${fmtUsd(fullPredict.totalUsd)}` +
        (target != null ? ` · target ${fmtUsd(target)} (remaining ${fmtUsd(target - fullPredict.totalUsd)})` : ""),
    ];
    // Surface coverage gaps
    const d = fullPredict.diagnostics;
    const gaps: string[] = [];
    if (d.edgesTotal > 0 && d.edgesWithCost < d.edgesTotal)
      gaps.push(`${d.edgesTotal - d.edgesWithCost} edges have no price`);
    if (d.legsTotal > 0 && d.legsWithLodgingPredict < d.legsTotal)
      gaps.push(`${d.legsTotal - d.legsWithLodgingPredict} legs missing lodging`);
    if (d.legsTotal > 0 && d.legsWithDailyPredict < d.legsTotal)
      gaps.push(`${d.legsTotal - d.legsWithDailyPredict} legs missing daily`);
    if (gaps.length > 0) lines.push(`  ⚠ gaps: ${gaps.join(", ")}`);
    budgetBlock = lines.join("\n");
  } catch {
    budgetBlock = "";
  }

  // Validation: surface conflicts inline so Compass sees them without a tool call
  const conflicts: string[] = [];
  const orderedLegs = [...top].sort((a, b) => a.orderIndex - b.orderIndex);
  for (let i = 1; i < orderedLegs.length; i++) {
    const prev = orderedLegs[i - 1], cur = orderedLegs[i];
    if (prev.departureDate && cur.arrivalDate && cur.arrivalDate < prev.departureDate) {
      conflicts.push(`${prev.name} ends ${fmt(prev.departureDate)} but ${cur.name} starts ${fmt(cur.arrivalDate)}`);
    }
    const hasEdge = edges.some(
      (e) => e.fromLocationId === prev.id && e.toLocationId === cur.id
    );
    if (!hasEdge) conflicts.push(`No edge: ${prev.name} → ${cur.name}`);
  }
  const conflictsBlock = conflicts.length > 0
    ? `⚠ Conflicts:\n  - ${conflicts.join("\n  - ")}`
    : "";

  // Proactive-behavior blocks: needs-checklist gaps, route-geometry zigzag
  // audit, activity-pick status. All deterministic (no LLM, no network),
  // each returns "" when there's nothing worth saying.
  const [needsBlock, routeBlock, activityBlock] = await Promise.all([
    buildNeedsAuditBlock(),
    buildRouteAuditBlock(),
    buildActivityPicksBlock(),
  ]);

  return [
    `Trip: ${trip.name} (${fmt(trip.startDate)} → ${fmt(trip.endDate)}, target ${trip.budgetUsd != null ? fmtUsd(trip.budgetUsd) : "$?"})`,
    "",
    `Legs (${top.length}):`,
    legBlocks.join("\n"),
    "",
    edgesBlock,
    "",
    tasksBlock,
    budgetBlock ? "\n" + budgetBlock : "",
    conflictsBlock ? "\n" + conflictsBlock : "",
    needsBlock ? "\n" + needsBlock : "",
    routeBlock ? "\n" + routeBlock : "",
    activityBlock ? "\n" + activityBlock : "",
  ].join("\n");
}
