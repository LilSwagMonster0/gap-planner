// Cognition bus bridge for the gap planner (Next.js side).
//
// p1-apps: the OLD cognition bus (brain API POST /api/cognition/emit on :8810) retired with the OLD brain,
// and the NEW release has no planner cognition route, so an emit is a no-op. Callers keep calling it:
// the hard contract (never throws, never adds turn latency) is unchanged.

interface EmitPayload {
  kind: string;            // "chat_in" | "chat_out" | "task_start" | ...
  agent: string;           // "compass" | "scout" | "sky" | ...
  surface?: string;        // "gap_planner"
  thread_id?: string;      // Prisma sessionId
  subject?: string;
  body?: string;
  ref_id?: string;
  meta?: Record<string, unknown>;
}

export async function emitCognition(_payload: EmitPayload): Promise<void> {
  return;
}
