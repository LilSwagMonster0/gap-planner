// Background chat runner: keeps Compass running even if the SSE client
// disconnects (the owner tabs to the Map). The agent persists to the
// pre-created assistant Message row; a polling/SSE client mirrors progress
// from the in-memory bus or directly from the DB.

import { EventEmitter } from "events";
import { prisma } from "@/lib/db";
import { runCompass, type CompassEvent, type ToolEvent } from "./compass";
import { advanceTour, parseTourRun, NEXT_CUE_RE } from "@/lib/tour-runner";
import { emitCognition } from "./cognition-emit";

interface ToolWithSub extends ToolEvent {
  subEvents?: Array<{ agent: "scout" | "sky"; kind: "tool" | "text" | "error"; tool?: any; text?: string; error?: string }>;
}

interface RunState {
  sessionId: string;
  assistantMsgId: string;
  text: string;
  thinking: string;
  toolCalls: ToolWithSub[];
  error: string | null;
  authMode?: string;
  done: boolean;
  events: CompassEvent[]; // replay buffer for late subscribers
  emitter: EventEmitter;
  flushTimer: NodeJS.Timeout | null;
  dirty: boolean;
  // User-initiated abort: stops the in-flight Compass turn cleanly so a new
  // prompt can be sent immediately. Also propagates to the Anthropic SDK's
  // streaming call via signal.
  abortController: AbortController;
  aborted: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __compassRuns: Map<string, RunState> | undefined;
}

const runs: Map<string, RunState> = global.__compassRuns ?? new Map();
if (process.env.NODE_ENV !== "production") global.__compassRuns = runs;

const FLUSH_INTERVAL_MS = 350;

export function getActiveRun(sessionId: string): RunState | undefined {
  return runs.get(sessionId);
}

export function hasActiveRun(sessionId: string): boolean {
  const r = runs.get(sessionId);
  return !!r && !r.done;
}

// Force-clears any stuck streaming flag for a session's messages. Used when
// the user hits Stop but the in-memory run is already gone (e.g. process
// restarted mid-turn). Without this, ChatPanel's poll keeps seeing
// streaming=true on the orphaned row and the Send button stays hidden.
// Also clears any active tourRun so the panel unblocks completely.
export async function forceUnstickSession(sessionId: string): Promise<{ messages: number; tour: boolean }> {
  const [u, s] = await Promise.all([
    prisma.message.updateMany({
      where: { sessionId, streaming: true },
      data: { streaming: false, error: "[stopped — server lost track of this turn]" },
    }),
    prisma.chatSession.update({
      where: { id: sessionId },
      data: { tourRun: null },
      select: { id: true },
    }).catch(() => null),
  ]);
  return { messages: u.count, tour: !!s };
}

// User-initiated abort. Trips the AbortController so the SDK stream throws
// (or kills the CLI subprocess), the runCompass loop bails out, and the
// per-message DB row's streaming flag flips to false. Also writes the row
// immediately so the polling UI unfreezes even if process cleanup is slow.
//
// Critical: marks the run done() right away so hasActiveRun() returns false
// IMMEDIATELY. Otherwise a Compass turn parked inside a Tavily fetch keeps
// hasActiveRun true for 30+ seconds and the next POST /api/chat 409s — which
// looks like the Stop button doing nothing.
export function abortRun(sessionId: string): boolean {
  const r = runs.get(sessionId);
  if (!r || r.done) return false;
  r.aborted = true;
  // Mark done so a fresh user prompt isn't blocked by hasActiveRun().
  r.done = true;
  if (r.flushTimer) { clearInterval(r.flushTimer); r.flushTimer = null; }
  try { r.abortController.abort(); } catch {}
  // Best-effort immediate UI unfreeze.
  prisma.message.update({
    where: { id: r.assistantMsgId },
    data: {
      streaming: false,
      error: r.error || "[stopped by user]",
      content: r.text,
      thinking: r.thinking || null,
      toolCalls: r.toolCalls.length ? JSON.stringify(r.toolCalls) : null,
    },
  }).catch(() => { /* finally block will retry */ });
  return true;
}

async function flushToDb(state: RunState) {
  if (!state.dirty) return;
  state.dirty = false;
  try {
    await prisma.message.update({
      where: { id: state.assistantMsgId },
      data: {
        content: state.text,
        thinking: state.thinking || null,
        toolCalls: state.toolCalls.length ? JSON.stringify(state.toolCalls) : null,
        error: state.error,
      },
    });
  } catch (e) {
    // The row may have been deleted by the user. Mark done so the loop exits.
    console.error("[chat-runner] flush failed:", e);
    state.done = true;
  }
}

export async function startCompassRun(opts: {
  sessionId: string;
  userMessage: string;
  member?: { email: string | null; id: string | null } | null;
}): Promise<{ assistantMsgId: string }> {
  const { sessionId, userMessage, member } = opts;
  // herd capture C2d16: the existing owner contract — no member (null or
  // undefined) is the owner himself; a member object is a co-pilot. Carried on
  // both cognition events so the brain can keep co-pilot turns out of
  // the owner's capture/recall. Strict boolean, never derived from anything else.
  const cameronOwner = member == null;

  if (hasActiveRun(sessionId)) {
    throw Object.assign(new Error("a turn is already in progress for this session"), { status: 409 });
  }

  // ─── Server-driven tour intercept ────────────────────────────────────
  // If a tourRun is active on this session AND the user's message matches
  // the "next" cue, skip the LLM entirely and advance the tour. The
  // /api/tour/next route (called via advanceTour) inserts an assistant
  // message with the tour_focus tool call shape; the polling page picks
  // it up and animates. No LLM round-trip needed.
  const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
  const tourRun = parseTourRun(session?.tourRun ?? null);
  if (tourRun && NEXT_CUE_RE.test(userMessage)) {
    await prisma.message.create({
      data: { sessionId, role: "USER", content: userMessage },
    });
    await prisma.chatSession.update({
      where: { id: sessionId },
      data: { updatedAt: new Date() },
    });
    // Fire-and-forget the advance; the assistant message it inserts will
    // surface to the polling page on the next tick.
    advanceTour(sessionId).catch((e) => console.error("[tour-next] failed:", e));
    // Return a synthetic assistantMsgId — the response body uses it but
    // there's no in-flight run to abort, so the value just needs to be a
    // non-empty string the SSE handler can echo back.
    return { assistantMsgId: `tour-next-${Date.now()}` };
  }

  // If the session has uploaded attachments, prepend an [ATTACHMENTS] block
  // to the user message so Compass sees the absolute filesystem paths and
  // can use the Claude Code CLI's native Read tool to open them (PDFs,
  // images, text — all handled natively by the CLI). We do this BEFORE
  // persisting the message so the on-the-record version is what Compass
  // saw, not the raw user text alone.
  const attachments = await prisma.attachment.findMany({
    where: { sessionId },
    orderBy: { uploadedAt: "asc" },
    select: { filename: true, mimeType: true, sizeBytes: true, storagePath: true },
  });
  const attachmentHeader = attachments.length === 0
    ? ""
    : "[ATTACHMENTS — files uploaded to this chat. Use your Read tool to open any of these absolute paths when relevant:\n"
      + attachments.map((a) => `- ${a.filename} (${a.mimeType}, ${Math.round(a.sizeBytes / 1024)}KB): ${a.storagePath}`).join("\n")
      + "]\n\n";
  const augmentedUserMessage = attachmentHeader + userMessage;

  // Persist user message + create the assistant placeholder up front so the
  // streaming row is queryable from any client immediately. We persist the
  // ORIGINAL user text (not the augmented one with [ATTACHMENTS]) so the
  // chat panel shows what the owner typed, not the synthetic header.
  await prisma.message.create({
    data: { sessionId, role: "USER", content: userMessage },
  });
  await prisma.chatSession.update({
    where: { id: sessionId },
    data: { updatedAt: new Date() },
  });

  // Unified cognition bus — emit chat_in so Sol's preflight on Telegram /
  // Mr.Memory's chat / the compactor all see this Compass turn.
  emitCognition({
    kind: "chat_in",
    agent: "compass",
    surface: "gap_planner",
    thread_id: sessionId,
    subject: "compass-turn",
    body: userMessage.slice(0, 4000),
    meta: { cameron_owner: cameronOwner },
  });

  const assistantMsg = await prisma.message.create({
    data: {
      sessionId,
      role: "ASSISTANT",
      agentName: "compass",
      content: "",
      streaming: true,
    },
  });

  // Build history (everything except this just-inserted assistant placeholder).
  const prev = await prisma.message.findMany({
    where: {
      sessionId,
      role: { in: ["USER", "ASSISTANT"] },
      id: { not: assistantMsg.id },
    },
    orderBy: { createdAt: "asc" },
  });
  // Exclude the user message we just wrote — it's already the prompt.
  const history = prev.slice(0, -1).map((m) => ({
    role: (m.role === "USER" ? "user" : "assistant") as "user" | "assistant",
    content: m.content,
  }));

  const state: RunState = {
    sessionId,
    assistantMsgId: assistantMsg.id,
    text: "",
    thinking: "",
    toolCalls: [],
    error: null,
    done: false,
    events: [],
    emitter: new EventEmitter(),
    flushTimer: null,
    dirty: false,
    abortController: new AbortController(),
    aborted: false,
  };
  state.emitter.setMaxListeners(50);
  runs.set(sessionId, state);

  state.flushTimer = setInterval(() => { flushToDb(state); }, FLUSH_INTERVAL_MS);

  // Auto-title the session from the first user message.
  prisma.chatSession.findUnique({ where: { id: sessionId } }).then((s) => {
    if (s && s.title === "New session" && userMessage.length > 4) {
      prisma.chatSession.update({
        where: { id: sessionId },
        data: { title: userMessage.slice(0, 60) },
      }).catch(() => {});
    }
  }).catch(() => {});

  // Fire and forget. The run lives on the runs map; clients subscribe via bus.
  (async () => {
    const sideEffects: Array<{ kind: "location" | "edge" | "task"; id?: string }> = [];
    try {
      for await (const ev of runCompass({ sessionId, userMessage: augmentedUserMessage, history, signal: state.abortController.signal, member })) {
        // Honour user abort between events. The SDK signal will also throw
        // mid-stream, but this catches the gap between rounds.
        if (state.aborted) break;
        // Update aggregate state.
        if (ev.type === "auth") state.authMode = ev.authStatus?.mode;
        if (ev.type === "text" && ev.text) { state.text += ev.text; state.dirty = true; }
        if (ev.type === "thinking" && ev.text) { state.thinking += ev.text; state.dirty = true; }
        if (ev.type === "tool" && ev.tool) {
          const idx = state.toolCalls.findIndex((t) => t.id === ev.tool!.id);
          if (idx >= 0) {
            state.toolCalls[idx] = { ...state.toolCalls[idx], ...ev.tool, subEvents: state.toolCalls[idx].subEvents };
          } else {
            state.toolCalls.push({ ...ev.tool, subEvents: [] });
          }
          state.dirty = true;
        }
        if (ev.type === "sub_event" && ev.parentToolId && ev.subEvent) {
          const idx = state.toolCalls.findIndex((t) => t.id === ev.parentToolId);
          if (idx >= 0) {
            const cur = state.toolCalls[idx];
            const subs = cur.subEvents || [];
            const sub = ev.subEvent as any;
            if (sub.type === "tool" && sub.tool) {
              const subIdx = subs.findIndex((e) => e.kind === "tool" && e.tool?.id === sub.tool.id);
              if (subIdx >= 0) subs[subIdx].tool = sub.tool;
              else subs.push({ agent: ev.subAgent!, kind: "tool", tool: sub.tool });
            } else if (sub.type === "text" && sub.text) {
              const last = subs[subs.length - 1];
              if (last?.kind === "text" && last.agent === ev.subAgent) last.text = (last.text || "") + sub.text;
              else subs.push({ agent: ev.subAgent!, kind: "text", text: sub.text });
            } else if (sub.type === "error" && sub.error) {
              subs.push({ agent: ev.subAgent!, kind: "error", error: sub.error });
            }
            cur.subEvents = subs;
            state.dirty = true;
          }
        }
        if (ev.type === "error" && ev.error) {
          state.error = ev.error;
          state.dirty = true;
        }
        if (ev.type === "done" && ev.sideEffects) {
          for (const se of ev.sideEffects) sideEffects.push(se);
        }

        state.events.push(ev);
        if (state.events.length > 5000) state.events.splice(0, 1000);
        state.emitter.emit("event", ev);

        if (ev.type === "done" || ev.type === "error") break;
      }
    } catch (e: any) {
      // AbortError is an expected user-initiated stop — record cleanly, not as a crash.
      if (state.aborted || (e?.name === "AbortError")) {
        state.error = "[stopped by user]";
      } else {
        state.error = String(e?.message || e);
      }
      const errEv: CompassEvent = { type: "error", error: state.error };
      state.events.push(errEv);
      state.emitter.emit("event", errEv);
    } finally {
      // Final flush — ensures everything written before we mark streaming=false.
      state.dirty = true;
      if (state.flushTimer) clearInterval(state.flushTimer);
      state.flushTimer = null;
      try {
        await prisma.message.update({
          where: { id: state.assistantMsgId },
          data: {
            content: state.text,
            thinking: state.thinking || null,
            toolCalls: state.toolCalls.length ? JSON.stringify(state.toolCalls) : null,
            error: state.error,
            streaming: false,
          },
        });
      } catch (e) {
        console.error("[chat-runner] final flush failed:", e);
      }

      state.done = true;

      // Unified cognition bus — Compass's final assistant message lands on
      // the bus so Sol on Telegram can recall it later (and the nightly
      // compactor will distill the whole session into a memory).
      emitCognition({
        kind: "chat_out",
        agent: "compass",
        surface: "gap_planner",
        thread_id: state.sessionId,
        subject: "compass-reply",
        body: (state.text || "").slice(0, 8000),
        ref_id: state.assistantMsgId,
        meta: {
          tool_calls: state.toolCalls.length,
          has_error: !!state.error,
          cameron_owner: cameronOwner,
        },
      });

      const doneEv: CompassEvent = { type: "done", sideEffects };
      state.emitter.emit("event", doneEv);
      state.emitter.emit("close");

      // Keep the entry around briefly so any in-flight subscribers can
      // observe the final events; then drop it.
      setTimeout(() => {
        if (runs.get(sessionId) === state) runs.delete(sessionId);
      }, 5000);
    }
  })();

  return { assistantMsgId: assistantMsg.id };
}

// Subscribe an SSE client to a running session. Replays buffered events first,
// then forwards new ones. Caller signals abort via the AbortSignal.
export async function* subscribeToRun(
  sessionId: string,
  signal: AbortSignal,
): AsyncGenerator<CompassEvent> {
  const state = runs.get(sessionId);
  if (!state) return;

  // Replay anything we already have so a late subscriber catches up.
  for (const ev of state.events) yield ev;
  if (state.done) return;

  // Live forwarding via a queue + waiter.
  const queue: CompassEvent[] = [];
  let resolver: (() => void) | null = null;
  const wake = () => { resolver?.(); resolver = null; };
  const onEvent = (ev: CompassEvent) => { queue.push(ev); wake(); };
  const onClose = () => { wake(); };

  state.emitter.on("event", onEvent);
  state.emitter.on("close", onClose);
  signal.addEventListener("abort", wake);

  try {
    while (!state.done || queue.length > 0) {
      if (signal.aborted) return;
      while (queue.length > 0) {
        const ev = queue.shift()!;
        yield ev;
        if (ev.type === "done" || ev.type === "error") return;
      }
      if (state.done) return;
      await new Promise<void>((res) => { resolver = res; });
    }
  } finally {
    state.emitter.off("event", onEvent);
    state.emitter.off("close", onClose);
    signal.removeEventListener("abort", wake);
  }
}
