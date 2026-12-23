import { abortRun, hasActiveRun, forceUnstickSession } from "@/lib/agents/chat-runner";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const url = new URL(req.url);
  const sessionId = url.searchParams.get("sessionId") ?? (await req.json().catch(() => ({}))).sessionId;
  if (!sessionId) {
    return new Response(JSON.stringify({ error: "sessionId required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!hasActiveRun(sessionId)) {
    // No in-memory run, but the DB may still have a streaming=true row from
    // a prior process that died mid-turn. Clear that so the UI unblocks.
    const swept = await forceUnstickSession(sessionId);
    return new Response(JSON.stringify({
      aborted: false,
      reason: "no active run",
      forceCleared: swept.messages > 0 || swept.tour,
      sweptMessages: swept.messages,
      sweptTour: swept.tour,
    }), { headers: { "Content-Type": "application/json" } });
  }
  const ok = abortRun(sessionId);
  return new Response(JSON.stringify({ aborted: ok }), {
    headers: { "Content-Type": "application/json" },
  });
}
