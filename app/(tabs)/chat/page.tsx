"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SessionSidebar } from "@/components/chat/SessionSidebar";
import { ChatPanel, ChatSkeleton } from "@/components/chat/ChatPanel";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";

interface Session { id: string; title: string; updatedAt: string; _count: { messages: number } }

export default function ChatPage() {
  const qc = useQueryClient();
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [createFailed, setCreateFailed] = React.useState(false);

  const { data: sessions } = useQuery<Session[]>({
    queryKey: ["sessions"],
    queryFn: async () => {
      const r = await fetch("/api/sessions");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const createSession = React.useCallback(async () => {
    setCreateFailed(false);
    try {
      const r = await fetch("/api/sessions", { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      const s = await r.json();
      await qc.invalidateQueries({ queryKey: ["sessions"] });
      setActiveId(s.id);
    } catch {
      setCreateFailed(true);
    }
  }, [qc]);

  // Auto-select most-recent session, or create one if none exist yet.
  // After a failed auto-create, wait for a manual retry — don't loop.
  React.useEffect(() => {
    if (!sessions || activeId || createFailed) return;
    if (sessions.length > 0) {
      setActiveId(sessions[0].id);
      return;
    }
    createSession();
  }, [sessions, activeId, createFailed, createSession]);

  return (
    <div className="flex h-full flex-1">
      <SessionSidebar activeId={activeId} onSelect={setActiveId} />
      {activeId ? (
        <ChatPanel sessionId={activeId} />
      ) : createFailed ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            eyebrow="No session"
            body="Couldn't start a chat session."
            action={
              <Button onClick={createSession}>
                <Plus className="h-3 w-3" /> Start a new session
              </Button>
            }
            className="w-full max-w-sm"
          />
        </div>
      ) : (
        // Sessions loading (or auto-creating the first one) — ghost the
        // pane instead of flashing a false empty state.
        <div className="min-h-0 flex-1 overflow-hidden px-3 py-4 md:px-6">
          <ChatSkeleton />
        </div>
      )}
    </div>
  );
}
