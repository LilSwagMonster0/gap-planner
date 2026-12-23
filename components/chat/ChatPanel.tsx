"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Send, AlertCircle, Square, ArrowDown, Compass as CompassIcon, CornerDownRight } from "lucide-react";
import { broadcastInvalidate } from "@/components/providers/QueryProvider";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { ToolCallCard, ThinkingCard, type ToolCall } from "./ToolCallCard";
import { AttachmentsBar } from "./AttachmentsBar";
import { Blocks, parseBlocks, plainText } from "./Markdown";
import { cn, safeJSON } from "@/lib/utils";
import { TWEEN_FAST } from "@/lib/motion";

/* Terminal-caret blink for the streaming cursor. steps() so it snaps like
   a real terminal; static under reduced motion. Scoped here — chat owns it. */
const CARET_CSS = `
@keyframes chat-caret{0%,49%{opacity:1}50%,100%{opacity:0}}
.chat-caret{animation:chat-caret 1.1s steps(1,end) infinite}
@media (prefers-reduced-motion: reduce){.chat-caret{animation:none}}
`;

interface PersistedMessage {
  id: string;
  role: "USER" | "ASSISTANT" | "TOOL" | "SYSTEM";
  agentName: string | null;
  content: string;
  toolCalls: string | null;
  thinking?: string | null;
  streaming?: boolean;
  error?: string | null;
  createdAt: string;
}

interface SessionDetail {
  id: string;
  title: string;
  messages: PersistedMessage[];
  // JSON-encoded TourRun if a server-driven tour is active for this session.
  tourRun: string | null;
}

interface AuthHealth { ok: boolean; mode: string; message: string; instructions: string | null; source: string | null }

/** Max one session refetch per this window during SSE bursts. */
const INVALIDATE_THROTTLE_MS = 400;
/** Within this many px of the bottom counts as "pinned" for autoscroll. */
const PIN_THRESHOLD_PX = 80;

const SUGGESTIONS = [
  "Compare El Chaltén vs Torres del Paine for the Patagonia leg.",
  "Add 5 days in Bali after New Zealand.",
  "What's the visa for Egypt and how much does it cost?",
  "Cheapest flight Tokyo → Sydney in early March 2027?",
  "Validate the whole plan — any conflicts?",
];

export function ChatPanel({ sessionId }: { sessionId: string }) {
  const qc = useQueryClient();
  // Count of SSE tail readers attached in THIS component (briefly 2 while a
  // send supersedes the reattach reader). While > 0, events drive refetches
  // and the interval poll stays off entirely.
  const sseActiveRef = React.useRef(0);
  const sseAbortRef = React.useRef<AbortController | null>(null);

  const { data, isLoading } = useQuery<SessionDetail>({
    queryKey: ["session", sessionId],
    queryFn: async () => {
      const r = await fetch(`/api/sessions/${sessionId}`);
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    // Fallback only: poll when a message is streaming but no SSE reader is
    // attached (e.g. the run started elsewhere, or the connection dropped).
    refetchInterval: (q) => {
      const d = q.state.data as SessionDetail | undefined;
      const streaming = d?.messages.some((m) => m.streaming);
      return streaming && sseActiveRef.current === 0 ? 1200 : false;
    },
  });
  const { data: health } = useQuery<AuthHealth>({
    queryKey: ["chat-health"],
    queryFn: async () => {
      const r = await fetch("/api/chat/health");
      return r.json();
    },
    // Window-focus refetch is enough — auth mode changes rarely.
    staleTime: 5 * 60_000,
  });

  const [draft, setDraft] = React.useState("");
  const [sending, setSending] = React.useState(false); // POSTing /api/chat
  // Stick-to-bottom: autoscroll only while the user is at (or near) the
  // bottom. Scrolling up to read detaches; scrolling back re-pins.
  const [pinned, setPinned] = React.useState(true);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  const streamingMsg = data?.messages.find((m) => m.streaming) || null;
  const isStreaming = !!streamingMsg;
  // A server-driven tour is also a "thing in progress" the user should be
  // able to stop, even though no LLM is streaming. Show the Stop button
  // whenever either is true.
  const tourActive = !!data?.tourRun;
  const showStop = isStreaming || tourActive;

  const streamingCalls = React.useMemo(
    () => safeJSON<ToolCall[]>(streamingMsg?.toolCalls ?? null, []),
    [streamingMsg?.toolCalls]
  );

  /* ── Throttled session invalidation ─────────────────────────────── */

  const lastInvalidateRef = React.useRef(0);
  const invalidateTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // At most one refetch per INVALIDATE_THROTTLE_MS, trailing-edge so the
  // last event of a burst always lands.
  const throttledSessionInvalidate = React.useCallback(() => {
    const run = () => {
      lastInvalidateRef.current = Date.now();
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    };
    const elapsed = Date.now() - lastInvalidateRef.current;
    if (elapsed >= INVALIDATE_THROTTLE_MS) { run(); return; }
    if (invalidateTimerRef.current) return;
    invalidateTimerRef.current = setTimeout(() => {
      invalidateTimerRef.current = null;
      run();
    }, INVALIDATE_THROTTLE_MS - elapsed);
  }, [qc, sessionId]);

  // Turn boundary (done/error): flush unconditionally, refresh everything
  // Compass may have mutated, and tell sibling browser tabs.
  const finishTurn = React.useCallback(() => {
    if (invalidateTimerRef.current) {
      clearTimeout(invalidateTimerRef.current);
      invalidateTimerRef.current = null;
    }
    lastInvalidateRef.current = Date.now();
    qc.invalidateQueries({ queryKey: ["session", sessionId] });
    const shared: Array<unknown[]> = [["trip"], ["tasks"], ["sessions"], ["budget"], ["insights"], ["picks"]];
    for (const k of shared) qc.invalidateQueries({ queryKey: k });
    broadcastInvalidate(shared);
  }, [qc, sessionId]);

  React.useEffect(() => () => {
    if (invalidateTimerRef.current) clearTimeout(invalidateTimerRef.current);
  }, []);

  /* ── SSE tail reader (shared by reattach + send) ────────────────── */

  // Tail an SSE body. Events only trigger refetches — the DB is canonical.
  const tailStream = React.useCallback(async (
    stream: ReadableStream<Uint8Array>,
    isCancelled: () => boolean,
  ) => {
    sseActiveRef.current += 1;
    let sawTurnEnd = false;
    try {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!isCancelled()) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";
        for (const ev of events) {
          if (!ev.startsWith("data: ")) continue;
          throttledSessionInvalidate();
          try {
            const parsed = JSON.parse(ev.slice(6).trim());
            if (parsed.type === "done" || parsed.type === "error") {
              sawTurnEnd = true;
              finishTurn();
              return;
            }
          } catch {}
        }
      }
    } finally {
      sseActiveRef.current -= 1;
      // Stream ended without a turn boundary (drop/abort): nudge one refetch
      // so refetchInterval re-evaluates — with no reader attached, the
      // fallback poll resumes if the run is still live server-side.
      if (!sawTurnEnd) throttledSessionInvalidate();
    }
  }, [throttledSessionInvalidate, finishTurn]);

  // Reattach SSE if a run is already in progress for this session when we
  // mount (e.g. user navigated away mid-turn and came back). Registers its
  // AbortController in the shared ref so send() can supersede it — only one
  // live reader at a time.
  React.useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    sseAbortRef.current = ac;
    (async () => {
      try {
        const resp = await fetch(`/api/chat?sessionId=${encodeURIComponent(sessionId)}`, {
          signal: ac.signal,
        });
        if (cancelled || ac.signal.aborted || resp.status !== 200 || !resp.body) return;
        await tailStream(resp.body, () => cancelled || ac.signal.aborted);
      } catch { /* aborted */ }
    })();
    return () => {
      cancelled = true;
      ac.abort();
      if (sseAbortRef.current === ac) sseAbortRef.current = null;
    };
  }, [sessionId, tailStream]);

  /* ── Autoscroll ─────────────────────────────────────────────────── */

  const handleScroll = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < PIN_THRESHOLD_PX);
  }, []);

  const jumpToLatest = React.useCallback((behavior: ScrollBehavior = "smooth") => {
    setPinned(true);
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      el?.scrollTo({ top: el.scrollHeight, behavior });
    });
  }, []);

  const msgCount = data?.messages.length ?? 0;
  const streamLen =
    (streamingMsg?.content?.length ?? 0) +
    (streamingMsg?.thinking?.length ?? 0) +
    (streamingMsg?.toolCalls?.length ?? 0);

  React.useEffect(() => {
    if (!pinned) return; // never fight the user's scroll position
    const el = scrollRef.current;
    if (!el) return;
    // Instant while streaming — queued smooth scrolls jitter against each
    // other at token speed. Smooth only for discrete message arrivals.
    el.scrollTo({ top: el.scrollHeight, behavior: isStreaming ? "auto" : "smooth" });
  }, [pinned, msgCount, streamLen, isStreaming]);

  /* ── Send ───────────────────────────────────────────────────────── */

  const send = async () => {
    if (!draft.trim() || sending || isStreaming) return;
    const message = draft.trim();
    setDraft("");
    setSending(true);

    // Optimistic append — the typed message shows instantly; the next
    // refetch replaces the tmp row with the persisted one.
    qc.setQueryData<SessionDetail>(["session", sessionId], (d) =>
      d
        ? {
            ...d,
            messages: [
              ...d.messages,
              {
                id: `tmp-${Date.now()}`,
                role: "USER" as const,
                agentName: null,
                content: message,
                toolCalls: null,
                createdAt: new Date().toISOString(),
              },
            ],
          }
        : d
    );
    jumpToLatest();

    // One live reader at a time: kill the reattach (or a prior send) tail.
    sseAbortRef.current?.abort();
    const ac = new AbortController();
    sseAbortRef.current = ac;

    try {
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, message }),
        signal: ac.signal,
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`chat ${resp.status}: ${txt}`);
      }
      // Refetch immediately so the placeholder assistant row appears.
      lastInvalidateRef.current = Date.now();
      qc.invalidateQueries({ queryKey: ["session", sessionId] });

      if (resp.body) {
        await tailStream(resp.body, () => ac.signal.aborted);
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        console.error(e);
        // Drop the optimistic row and put the text back so the user can retry.
        qc.invalidateQueries({ queryKey: ["session", sessionId] });
        setDraft((d) => d || message);
      }
    } finally {
      setSending(false);
      if (sseAbortRef.current === ac) sseAbortRef.current = null;
    }
  };

  return (
    // min-h-0 is critical: without it, this flex container expands to fit its
    // children's content (the messages list keeps growing), defeating the
    // overflow-y-auto on the inner scroll region. Matters when ChatPanel is
    // embedded in a constrained parent (e.g. the deep-dive split layout).
    <div className="flex min-h-0 flex-1 flex-col">
      <style>{CARET_CSS}</style>
      {/* Auth banner — shows whenever chat is unavailable. */}
      {health && !health.ok && (
        <div className="flex items-start gap-2 border-b border-accent-red/30 bg-accent-red/10 px-4 py-2 text-xs">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 text-accent-red shrink-0" />
          <div className="flex-1 text-text">
            <div className="font-mono uppercase tracking-[.14em] text-accent-red">chat unavailable</div>
            <div className="mt-0.5 text-text-muted">{health.message}</div>
            {health.instructions && (
              <div className="mt-0.5 text-text-dim">{health.instructions}</div>
            )}
          </div>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} onScroll={handleScroll} className="h-full overflow-y-auto px-3 py-4 md:px-6">
          {isLoading ? (
            <ChatSkeleton />
          ) : data?.messages.length === 0 ? (
            // First contact — center the console intro instead of leaving a
            // stub card floating over a black void.
            <div className="flex h-full items-center justify-center">
              <EmptyState
                eyebrow="Compass · sol gap-year planner"
                body="Knows the trip, your passport, the Tomorrowland anchor, ASU's deadline. Edits the map directly. Delegates to Scout (research) and Sky (flights). Show-thinking is on."
                className="w-full max-w-lg"
              >
                <div className="mt-3 flex flex-col gap-0.5 text-left">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setDraft(s)}
                      className="rounded-md px-2 py-1 text-left text-xs text-text-dim transition-colors duration-fast ease-out hover:bg-line hover:text-text"
                    >
                      &ldquo;{s}&rdquo;
                    </button>
                  ))}
                </div>
              </EmptyState>
            </div>
          ) : (
            <div className="mx-auto max-w-2xl space-y-5">
              {data?.messages.map((m) => (
                <Message
                  key={m.id}
                  role={m.role}
                  content={m.content}
                  thinking={m.thinking || ""}
                  toolCalls={m.toolCalls}
                  streaming={!!m.streaming}
                  error={m.error || undefined}
                />
              ))}
              <AnimatePresence>
                {isStreaming && !streamingMsg?.content && !streamingMsg?.thinking && streamingCalls.length === 0 && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={TWEEN_FAST}
                    className="flex items-center gap-3"
                  >
                    <CompassAvatar />
                    <span className="flex items-center gap-2 font-mono text-[11px] text-text-dim">
                      <span className="h-1.5 w-1.5 animate-pulseSoft rounded-full bg-accent-violet" />
                      thinking…
                    </span>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>

        {/* Un-pinned during a stream — offer the way back down. */}
        <AnimatePresence>
          {!pinned && isStreaming && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={TWEEN_FAST}
              className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
            >
              <Button
                variant="overlay"
                onClick={() => jumpToLatest()}
                className="pointer-events-auto shadow-2"
              >
                <ArrowDown className="h-3 w-3" /> latest
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="border-t border-line bg-bg-raised/40 px-3 py-3 md:px-6">
        <AttachmentsBar sessionId={sessionId} disabled={health ? !health.ok : false} />
        <div className="mx-auto flex max-w-2xl items-end gap-2">
          <Textarea
            placeholder={
              health && !health.ok
                ? "Chat unavailable — see banner above."
                : isStreaming
                ? "Compass is thinking — Stop to send a new prompt now…"
                : "Ask Compass — “cheapest way Rio → El Chaltén?”"
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (isStreaming || sending) return;
                send();
              }
            }}
            disabled={(health ? !health.ok : false)}
          />
          {showStop ? (
            <Button
              variant="danger"
              onClick={async () => {
                try {
                  // Abort any in-flight LLM run AND stop any active tour.
                  // Both are no-ops if not applicable, so it's safe to fire
                  // them in parallel.
                  await Promise.all([
                    fetch(`/api/chat/abort?sessionId=${encodeURIComponent(sessionId)}`, { method: "POST" }).catch(() => {}),
                    fetch(`/api/tour/stop`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ sessionId }),
                    }).catch(() => {}),
                  ]);
                } catch {}
                qc.invalidateQueries({ queryKey: ["session", sessionId] });
              }}
              title={tourActive
                ? "Stop the tour and unblock chat"
                : "Stop Compass mid-thinking so you can send a new prompt"}
            >
              <Square className="h-3 w-3" /> Stop
            </Button>
          ) : (
            <Button onClick={send} disabled={sending || !draft.trim() || (health ? !health.ok : false)}>
              <Send className="h-3 w-3" /> {sending ? "…" : "Send"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Ghosted conversation — shown while the session loads. Exported for the
 *  chat page shell so the pre-session state matches. */
export function ChatSkeleton() {
  const rows = [
    { user: false, h: "h-20", w: "w-3/4" },
    { user: true, h: "h-9", w: "w-1/2" },
    { user: false, h: "h-24", w: "w-2/3" },
  ];
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {rows.map((r, i) => (
        <div key={i} className={cn("flex gap-3", r.user && "flex-row-reverse")}>
          <Skeleton className="mt-0.5 h-6 w-6 shrink-0 rounded-full" />
          <div className={cn("flex flex-1 flex-col", r.user && "items-end")}>
            <Skeleton className={cn(r.h, r.w)} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ── Transcript atoms ───────────────────────────────────────────────── */

function CompassAvatar() {
  return (
    <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-accent-violet/40 bg-accent-violet/10 text-accent-violet">
      <CompassIcon className="h-3 w-3" />
    </div>
  );
}

function UserAvatar() {
  return (
    <div className="text-micro mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-bg-hover uppercase text-text-muted">
      you
    </div>
  );
}

// Memoized: during streaming only the streaming row's props change, so the
// rest of the transcript skips re-rendering (and re-parsing toolCalls JSON).
//
// Compass speaks as a flat transcript (violet left rule, no bubble) — the
// terminal feel; the user replies in a right-aligned bubble. A message
// that *ends on a question* gets its closing question set apart in a quiet
// violet card: Compass handing the pen back.
const Message = React.memo(function Message({
  role, content, thinking, toolCalls, streaming, error,
}: {
  role: "USER" | "ASSISTANT" | "TOOL" | "SYSTEM";
  content: string;
  thinking: string;
  toolCalls: string | null;
  streaming?: boolean;
  error?: string;
}) {
  const isUser = role === "USER";
  const calls = React.useMemo(() => safeJSON<ToolCall[]>(toolCalls, []), [toolCalls]);
  const blocks = React.useMemo(() => (isUser ? [] : parseBlocks(content)), [isUser, content]);

  if (isUser) {
    return (
      <div className="flex flex-row-reverse gap-3">
        <UserAvatar />
        <div className="flex min-w-0 max-w-[70%] flex-col items-end">
          <div className="whitespace-pre-wrap rounded-md border border-line bg-bg-panel px-3 py-2 text-sm text-text">
            {content}
          </div>
        </div>
      </div>
    );
  }

  const last = blocks[blocks.length - 1];
  const asks = !streaming && !error && last?.kind === "p" && plainText(last.text).endsWith("?");
  const bodyBlocks = asks ? blocks.slice(0, -1) : blocks;

  return (
    <div className="flex gap-3">
      <CompassAvatar />
      <div className="min-w-0 flex-1 space-y-2">
        {thinking && <ThinkingCard text={thinking} />}
        {calls.length > 0 && (
          <div className="space-y-1">
            {calls.map((t) => <ToolCallCard key={t.id} call={t} />)}
          </div>
        )}
        {content && bodyBlocks.length > 0 && (
          <div className="border-l-2 border-accent-violet/50 pl-3">
            <Blocks blocks={bodyBlocks} cursor={streaming} />
          </div>
        )}
        {asks && last && (
          <div className={cn("rounded-md border border-accent-violet/30 bg-accent-violet/5 px-3 py-2", bodyBlocks.length > 0 && "ml-3")}>
            <p className="text-label mb-1 flex items-center gap-1.5 text-accent-violet">
              <CornerDownRight className="h-3 w-3" /> compass asks
            </p>
            <Blocks blocks={[last]} />
          </div>
        )}
        {error && (
          <div className="rounded-md border border-accent-red/30 bg-accent-red/10 px-3 py-2 text-xs text-accent-red">
            <div className="font-mono uppercase tracking-[.14em]">error</div>
            <div className="mt-0.5 whitespace-pre-wrap text-text">{error}</div>
          </div>
        )}
      </div>
    </div>
  );
});
