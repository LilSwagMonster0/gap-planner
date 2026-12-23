import { askCompassQuestion, readCompassQuestion } from '@/lib/solis-compass';
import { solisRoute } from '@/lib/solis-route';
import { startCompassRun, subscribeToRun, hasActiveRun } from "@/lib/agents/chat-runner";
import { getTripContext } from "@/lib/active-trip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await req.json();
  // An explicit scoped variant keeps existing SSE clients unchanged. Auth runs before any source access.
  if (body?.requestId !== undefined || body?.tripId !== undefined || body?.expectedFingerprint !== undefined) return solisRoute(req, () => askCompassQuestion(body));
  const sessionId = body.sessionId as string | undefined;
  const userMessage = (body.message as string)?.trim();

  if (!sessionId || !userMessage) {
    return new Response(JSON.stringify({ error: "sessionId + message required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (hasActiveRun(sessionId)) {
    return new Response(JSON.stringify({ error: "a turn is already in progress for this session" }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Resolve who's talking: trip co-pilots carry the gp_member cookie. Owner
  // (the owner) has no cookie → member stays null and Compass uses owner framing.
  let member: { email: string | null; id: string | null } | null = null;
  try {
    const ctx = await getTripContext();
    if (ctx.isMember) member = { email: ctx.memberEmail, id: ctx.memberId };
  } catch { /* non-request context / no cookie — treat as owner */ }

  let assistantMsgId: string;
  try {
    const r = await startCompassRun({ sessionId, userMessage, member });
    assistantMsgId = r.assistantMsgId;
  } catch (e: any) {
    return new Response(JSON.stringify({ error: String(e?.message || e) }), {
      status: e?.status === 409 ? 409 : 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: string) => {
        try { controller.enqueue(encoder.encode(data)); }
        catch { /* client gone — background run keeps going */ }
      };
      send(`data: ${JSON.stringify({ type: "ready", assistantMsgId })}\n\n`);

      const ac = new AbortController();
      const onClose = () => ac.abort();
      // Detect client disconnect via the Request signal.
      req.signal.addEventListener("abort", onClose);

      try {
        for await (const ev of subscribeToRun(sessionId, ac.signal)) {
          send(`data: ${JSON.stringify(ev)}\n\n`);
          if (ev.type === "done" || ev.type === "error") break;
        }
      } catch {
        // ignore — abort path
      } finally {
        req.signal.removeEventListener("abort", onClose);
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

// Reattach: the chat tab can resubscribe to a run started in a previous
// page lifecycle. Returns 204 if nothing is running.
export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.has("requestId") || url.searchParams.has("tripId")) return solisRoute(req, () => readCompassQuestion({ requestId: url.searchParams.get("requestId"), tripId: url.searchParams.get("tripId"), locationId: url.searchParams.get("locationId") || null }));
  const sessionId = url.searchParams.get("sessionId");
  if (!sessionId) {
    return new Response(JSON.stringify({ error: "sessionId required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!hasActiveRun(sessionId)) {
    return new Response(null, { status: 204 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: string) => {
        try { controller.enqueue(encoder.encode(data)); } catch {}
      };
      const ac = new AbortController();
      const onClose = () => ac.abort();
      req.signal.addEventListener("abort", onClose);
      try {
        for await (const ev of subscribeToRun(sessionId, ac.signal)) {
          send(`data: ${JSON.stringify(ev)}\n\n`);
          if (ev.type === "done" || ev.type === "error") break;
        }
      } finally {
        req.signal.removeEventListener("abort", onClose);
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
