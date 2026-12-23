// Next.js instrumentation hook — runs once per server process at boot.
// We use it to sweep orphaned in-flight runs from before this process started.
//
// Why: the chat-runner keeps run state in an in-memory `runs` Map. If the
// server restarts mid-turn, the Map is gone but the DB still has Message
// rows with streaming=true and ChatSession rows with tourRun set. The
// frontend sees those, shows the Stop button, and blocks the Send button —
// but Stop can't abort a run that doesn't exist anymore. Result: the user
// can't talk to Compass.
//
// On boot we know with certainty there are no in-flight runs in this
// process. Anything still flagged streaming=true is from a dead process,
// safe to clear.

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Dynamic import to avoid edge-runtime resolution issues.
  const { prisma } = await import("./lib/db");
  try {
    const [stale, tours] = await Promise.all([
      prisma.message.updateMany({
        where: { streaming: true },
        data: { streaming: false, error: "[server restarted before this turn finished]" },
      }),
      prisma.chatSession.updateMany({
        where: { tourRun: { not: null } },
        data: { tourRun: null },
      }),
    ]);
    if (stale.count || tours.count) {
      console.log(`[instrumentation] cleared ${stale.count} orphaned streaming messages, ${tours.count} stale tours`);
    }
  } catch (e) {
    console.error("[instrumentation] orphan sweep failed:", e);
  }
}
