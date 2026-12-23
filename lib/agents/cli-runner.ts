// Claude Code CLI subprocess runner.
//
// When ANTHROPIC_API_KEY is unavailable, Compass talks to Claude via the
// Claude Code CLI (`claude --output-format stream-json -p <prompt>`). This
// runs under the owner's Pro Max subscription — no extra billing.
//
// Tool use over CLI: Claude Code's native tools (Read, Write, Bash, …) aren't
// the right primitives for our planning ops (we want add_location, query_scout,
// etc.). So we expose ours through a structured-marker protocol the CLI's
// model emits in plain text:
//
//   <<<TOOL>>>{"name":"add_location","input":{"name":"Bali","country_code":"ID"}}<<<END>>>
//
// The streaming parser detects these blocks, executes the tool server-side,
// and on the next round calls the CLI again with a `<<<TOOL_RESULT id="…">>>`
// block injected into the conversation. Loop until the model stops emitting
// tool markers.

import { spawn } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { getClaudeBin } from "./anthropic-client";
import { selfPacket } from "./brain-bridge";
import { newPath } from "../newRoots";

/** p1-apps: the CLI runs in the planner's own NEW work dir (GAP_AGENT_WORKDIR, else
 *  ${SOL_APP_STATE}/apps/gap-planner/agent-workdir): the release is read-only and the OLD checkout is never
 *  a cwd. Sol's identity comes from the kernel layered into the system prompt, not a cwd CLAUDE.md. */
function agentWorkdir(): string {
  const dir = newPath("GAP_AGENT_WORKDIR", "gap-planner", "agent-workdir");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export interface CliEvent {
  type: "text" | "thinking" | "tool_intent" | "done" | "error";
  text?: string;
  tool?: { id: string; name: string; input: unknown };
  error?: string;
}

interface CliOpts {
  prompt: string;
  systemPrompt: string;
  maxTurnSeconds?: number;
  /** Model to run. Defaults to the bare "opus" alias, which the Claude Code
   * CLI resolves to the *latest* Opus (4.8 today, future versions without a
   * code change). Passing the family alias rather than a pinned id also
   * guarantees Opus specifically — it won't silently drop to Sonnet the way an
   * unspecified default can when a Max plan nears its usage limit. Per
   * the owner's standing rule: Compass + Scout must always run latest Opus. */
  model?: string;
  /** When this aborts, the subprocess is killed and the generator emits
   * a final 'error' event so the for-await loop exits promptly. */
  signal?: AbortSignal;
  /** self_packet cap — which persona identity to layer over systemPrompt.
   * Defaults to "sol" (base identity, no persona overlay) for callers
   * that don't have a matching agents/personas/*.md file, e.g.
   * research-synthesis's silent JSON emitter. */
  cap?: string;
  /** Whether this turn produces user-facing prose. False skips the voice
   * contract + [now] feeling line — self_packet's contract for silent
   * organs (classifiers, JSON emitters). Defaults to true. */
  speaks?: boolean;
}

const TOOL_OPEN = "<<<TOOL>>>";
const TOOL_CLOSE = "<<<END>>>";
const THINK_OPEN = "<<<THINK>>>";
// Accept BOTH closes for THINK — the model often emits <<<END>>> (matching
// TOOL's close) by analogy. Previously the parser waited forever for
// <<<ENDTHINK>>>, then dumped the entire remaining buffer (including all
// subsequent TOOL blocks) as raw text on stream close. Result: deep-start
// produced zero pins/edges and the user saw raw protocol markers in the
// assistant message. New behavior: take whichever close comes first.
const THINK_CLOSES = ["<<<ENDTHINK>>>", "<<<END>>>"];

// Run one Claude CLI subprocess turn. Yields text/thinking/tool_intent
// events as they stream out of the model. Buffers events through an internal
// queue because the stdout reader runs in callback-land but we expose an
// async-iterator API.
export async function* runClaudeCliTurn(opts: CliOpts): AsyncGenerator<CliEvent> {
  let bin: string;
  try { bin = getClaudeBin(); } catch (e: any) {
    yield { type: "error", error: String(e?.message || e) };
    return;
  }

  // Inject the self_packet identity envelope at the top of the system
  // prompt so Compass / Scout / Sky's persona overlay sits on top of the
  // same identity Telegram-Sol and Mr.Fix-Sol see. Replaces the old
  // hand-copied sol-identity.ts (spinefix) — that file read sol_identity.md
  // directly and bypassed self_packet's budget-trimming and LIVE
  // feeling/bus-event composition entirely.
  const packet = await selfPacket(opts.cap ?? "sol", { speaks: opts.speaks ?? true, tools: "full" });
  const layeredSystem = packet.static
    ? `${packet.static}\n\n---\n\n## Your persona for this turn\n\n${opts.systemPrompt}`
    : opts.systemPrompt;

  const fullPrompt = `[SYSTEM]\n${layeredSystem}\n[/SYSTEM]\n\n${packet.live ? `${packet.live}\n\n` : ""}${opts.prompt}`;

  const env = { ...process.env };
  // Auth (p1-apps): the NEW guard injects the included-subscription token (CLAUDE_CODE_OAUTH_TOKEN) from the
  // NEW credential bundle; keep it and point the CLI at a config dir in this app's NEW home (no credentials
  // file, so the token is honored). No token: fall back to whatever stored login exists. The OLD
  // ~/.claude/brain_oauth_token file is never read.
  delete env.ANTHROPIC_API_KEY;
  if ((env.CLAUDE_CODE_OAUTH_TOKEN || "").trim()) {
    env.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude-brain");
    fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  } else {
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
  }
  if (!env.HOME) env.HOME = os.homedir();
  env.PATH = `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${env.PATH || ""}`;

  const args = [
    "--dangerously-skip-permissions",
    "--output-format", "stream-json",
    "--verbose",
    // Always latest Opus (see CliOpts.model). "opus" tracks the newest Opus
    // and pins the family so Compass/Scout never silently fall back to Sonnet.
    "--model", opts.model ?? "opus",
    "-p", fullPrompt,
  ];

  // cwd is the planner's own NEW work dir (agentWorkdir).
  const proc = spawn(bin, args, { env, cwd: agentWorkdir(), stdio: ["ignore", "pipe", "pipe"] });

  // Watchdog. On expiry we SIGKILL the subprocess, which the 'close' handler
  // sees as code===null (killed by signal, not a real exit). `timedOut` lets
  // that handler tell a genuine timeout apart from a clean exit (code 0) or a
  // user abort, so a hung/slow run surfaces as a typed timeout error instead
  // of a mis-reported "done" turn.
  const tmo = opts.maxTurnSeconds ?? 600;
  let timedOut = false;
  const watchdog = setTimeout(() => {
    timedOut = true;
    try { proc.kill("SIGKILL"); } catch {}
  }, tmo * 1000);

  // User-initiated abort: kill the subprocess promptly and emit an error
  // event so the awaiting consumer breaks out of its loop.
  let abortedByUser = false;
  const onAbort = () => {
    abortedByUser = true;
    try { proc.kill("SIGKILL"); } catch {}
  };
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort);
  }

  // ── Event queue + producer/consumer plumbing ──
  // We push events into a queue from the stdout 'data' listener and pull from
  // the queue inside the async generator. The queue is bounded by promises so
  // backpressure is handled implicitly.
  const queue: CliEvent[] = [];
  let resolveNext: (() => void) | null = null;
  let finished = false;
  let stderrBuf = "";

  const emit = (ev: CliEvent) => {
    queue.push(ev);
    if (resolveNext) { const r = resolveNext; resolveNext = null; r(); }
  };

  // ── Marker-protocol text demuxer ──
  // textBuffer accumulates raw text deltas across multiple 'assistant' events.
  // When a complete <<<TOOL>>>...<<<END>>> or <<<THINK>>>...<<<ENDTHINK>>> is
  // seen, we emit a tool_intent / thinking event. Any text outside markers is
  // emitted as text events.
  let textBuffer = "";
  const consumeText = (delta: string) => {
    textBuffer += delta;
    while (true) {
      const tOpen = textBuffer.indexOf(TOOL_OPEN);
      const thOpen = textBuffer.indexOf(THINK_OPEN);
      const positions = [tOpen, thOpen].filter((i) => i >= 0).sort((a, b) => a - b);
      const firstMarker = positions[0] ?? -1;

      if (firstMarker === -1) {
        if (textBuffer.length > 0) {
          // Hold back the last 16 chars in case a partial marker is forming.
          const hold = Math.min(textBuffer.length, 16);
          if (textBuffer.length > hold) {
            emit({ type: "text", text: textBuffer.slice(0, -hold) });
            textBuffer = textBuffer.slice(-hold);
          }
        }
        return;
      }

      if (firstMarker > 0) {
        emit({ type: "text", text: textBuffer.slice(0, firstMarker) });
        textBuffer = textBuffer.slice(firstMarker);
      }

      if (textBuffer.startsWith(TOOL_OPEN)) {
        const close = textBuffer.indexOf(TOOL_CLOSE, TOOL_OPEN.length);
        if (close === -1) return; // wait for more
        const inner = textBuffer.slice(TOOL_OPEN.length, close);
        textBuffer = textBuffer.slice(close + TOOL_CLOSE.length);
        try {
          const obj = JSON.parse(inner);
          const id = obj.id || `t_${Date.now()}_${queue.length}`;
          emit({ type: "tool_intent", tool: { id, name: obj.name, input: obj.input || {} } });
        } catch {
          // Not parseable — treat as plain text so the user sees something.
          emit({ type: "text", text: TOOL_OPEN + inner + TOOL_CLOSE });
        }
        continue;
      }
      if (textBuffer.startsWith(THINK_OPEN)) {
        // Find the earliest close marker — either <<<ENDTHINK>>> or <<<END>>>
        // (the model often uses the latter). If neither is present yet, wait.
        let closeIdx = -1;
        let closeMarker = "";
        for (const m of THINK_CLOSES) {
          const i = textBuffer.indexOf(m, THINK_OPEN.length);
          if (i !== -1 && (closeIdx === -1 || i < closeIdx)) {
            closeIdx = i;
            closeMarker = m;
          }
        }
        if (closeIdx === -1) return;
        const inner = textBuffer.slice(THINK_OPEN.length, closeIdx);
        textBuffer = textBuffer.slice(closeIdx + closeMarker.length);
        emit({ type: "thinking", text: inner });
        continue;
      }
      return;
    }
  };

  // ── Stream-JSON line parser (data-listener style — works regardless of
  //     async-iterator support on the stream). ──
  let lineBuffer = "";
  let resultText = ""; // captured from `result` event as a fallback
  let assistantTextEverEmitted = false;

  proc.stdout!.setEncoding("utf8");
  proc.stdout!.on("data", (chunk: string) => {
    lineBuffer += chunk;
    let idx;
    while ((idx = lineBuffer.indexOf("\n")) >= 0) {
      const line = lineBuffer.slice(0, idx).trim();
      lineBuffer = lineBuffer.slice(idx + 1);
      if (!line) continue;
      let ev: any;
      try { ev = JSON.parse(line); } catch { continue; }

      // Assistant message — pull text deltas, route through marker demuxer.
      if (ev.type === "assistant" && ev.message?.content) {
        const blocks = Array.isArray(ev.message.content) ? ev.message.content : [];
        for (const b of blocks) {
          if (b.type === "text" && typeof b.text === "string") {
            assistantTextEverEmitted = true;
            consumeText(b.text);
          } else if (b.type === "thinking" && typeof b.thinking === "string") {
            emit({ type: "thinking", text: b.thinking });
          }
        }
      }

      // Final result event — capture the canonical answer in case we missed
      // some assistant deltas (rare, but cheap insurance).
      if (ev.type === "result" && typeof ev.result === "string") {
        resultText = ev.result;
      }
    }
  });

  proc.stderr!.setEncoding("utf8");
  proc.stderr!.on("data", (chunk: string) => {
    stderrBuf += chunk;
    if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
  });

  proc.on("close", (code, signal) => {
    if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
    clearTimeout(watchdog);
    const wake = () => { if (resolveNext) { const r = resolveNext; resolveNext = null; r(); } };
    if (abortedByUser) {
      emit({ type: "error", error: "[stopped by user]" });
      finished = true;
      wake();
      return;
    }
    // Watchdog timeout: the subprocess was SIGKILL'd after maxTurnSeconds, so
    // `code` is null (killed by signal, not a real exit). Surface a typed
    // timeout error and return BEFORE the textBuffer flush below — otherwise a
    // stuck/slow run would dump a half-formed answer (mid-sentence, empty, or
    // raw <<<TOOL>>> markers) as a normal "done" turn, so a hung server just
    // looks like a lazy reply.
    if (timedOut) {
      const secs = opts.maxTurnSeconds ?? 600;
      emit({
        type: "error",
        error: `Compass took too long and timed out after ${secs}s — Sol stopped it. Give it another try; if it keeps happening, tell the owner.`,
      });
      finished = true;
      wake();
      return;
    }
    // Flush any remaining text (e.g. a trailing partial that never had more data).
    if (textBuffer.length > 0) {
      emit({ type: "text", text: textBuffer });
      textBuffer = "";
    }
    // If we never saw any assistant text but did capture a final result, emit it now.
    if (!assistantTextEverEmitted && resultText) {
      emit({ type: "text", text: resultText });
    }
    // A nonzero exit OR death-by-signal (code===null from an unexpected kill,
    // e.g. OOM) is a failure — never report it as a completed turn.
    if ((code && code !== 0) || signal) {
      // Translate the raw CLI failure into something a friend (not the owner)
      // can understand. The subscription path fails in two main ways: auth
      // (stale/needs re-login) and usage-limit (subscription maxed for the
      // window). Everything else gets a generic retry nudge.
      const raw = `${stderrBuf} ${resultText} ${textBuffer}`.toLowerCase();
      let friendly: string;
      if (/not logged in|please run \/login|invalid api key|oauth|unauthenticated|authentication/.test(raw)) {
        friendly = "Compass is briefly unavailable — Sol's Claude subscription needs a re-auth on the server. It usually clears on its own; if it sticks, tell the owner to restart the planner.";
      } else if (/usage limit|rate.?limit|exceeded|quota|too many requests|\b429\b|overloaded/.test(raw)) {
        friendly = "Compass is at its usage limit right now — Sol's Claude subscription is maxed for this window. Give it a few minutes and try again.";
      } else {
        const how = signal ? `signal ${signal}` : `exit ${code}`;
        friendly = `Compass hit an error and stopped (${how}). Try again — if it keeps happening, let the owner know.`;
      }
      emit({ type: "error", error: friendly });
    } else {
      emit({ type: "done" });
    }
    finished = true;
    wake();
  });

  proc.on("error", (e) => {
    emit({ type: "error", error: `spawn error: ${String((e as any)?.message || e)}` });
    finished = true;
    if (resolveNext) { const r = resolveNext; resolveNext = null; r(); }
    clearTimeout(watchdog);
  });

  // Consumer side — yield events as they arrive.
  while (true) {
    if (queue.length > 0) {
      const ev = queue.shift()!;
      yield ev;
      if (ev.type === "done" || ev.type === "error") return;
      continue;
    }
    if (finished) return;
    await new Promise<void>((r) => { resolveNext = r; });
  }
}
