"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, MessageSquare, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";

interface Session {
  id: string;
  title: string;
  updatedAt: string;
  _count: { messages: number };
}

export function SessionSidebar({
  activeId, onSelect,
}: { activeId: string | null; onSelect: (id: string) => void }) {
  const qc = useQueryClient();
  const [pendingDelete, setPendingDelete] = React.useState<Session | null>(null);
  const { data } = useQuery<Session[]>({
    queryKey: ["sessions"],
    queryFn: async () => {
      const r = await fetch("/api/sessions");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    // No interval poll — ChatPanel invalidates ["sessions"] at every turn
    // boundary (and broadcasts to sibling tabs); window focus covers the rest.
  });

  const create = useMutation({
    mutationFn: async () => {
      const r = await fetch("/api/sessions", { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: ["sessions"] });
      onSelect(s.id);
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const r = await fetch(`/api/sessions/${id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(await r.text());
    },
    onSuccess: async (_x, id) => {
      await qc.invalidateQueries({ queryKey: ["sessions"] });
      if (id === activeId) {
        const list = qc.getQueryData<Session[]>(["sessions"]);
        if (list && list[0]) onSelect(list[0].id);
      }
      toast.success("Session deleted");
    },
  });

  return (
    <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-bg-raised/30 md:flex">
      <div className="border-b border-line px-3 py-2">
        <Button
          variant="chip"
          className="w-full justify-center"
          onClick={() => create.mutate()}
          disabled={create.isPending}
        >
          <Plus className="h-3 w-3" /> NEW SESSION
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {!data ? (
          <div className="space-y-1.5">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : data.length === 0 ? (
          <p className="px-2 py-3 text-xs text-text-dim">No sessions yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {data.map((s) => (
              <li key={s.id} className="group relative">
                <button
                  onClick={() => onSelect(s.id)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md border-l-2 px-2 py-1.5 pr-7 text-left transition-colors duration-fast ease-out",
                    // Cyan is the selection rule, not the text — titles stay ink.
                    activeId === s.id
                      ? "border-l-accent-cyan bg-bg-raised"
                      : "border-l-transparent hover:bg-line"
                  )}
                >
                  <MessageSquare className={cn("mt-0.5 h-3 w-3 shrink-0", activeId === s.id ? "text-text-muted" : "text-text-dim")} />
                  <div className="flex-1 min-w-0">
                    <div className={cn("truncate text-xs", activeId === s.id ? "text-text" : "text-text-muted")}>
                      {s.title}
                    </div>
                    <div className="text-micro mt-0.5 tabular-nums text-text-dim">
                      {new Date(s.updatedAt).toLocaleDateString()} · {s._count.messages} msg
                    </div>
                  </div>
                </button>
                <button
                  onClick={() => setPendingDelete(s)}
                  className="absolute right-2 top-2 text-text-dim opacity-0 transition-opacity duration-fast ease-out hover:text-accent-red group-hover:opacity-100"
                  aria-label="Delete session"
                  title="Delete session"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => { if (!o) setPendingDelete(null); }}
        title="Delete session?"
        description={pendingDelete ? `“${pendingDelete.title}” and its messages will be removed.` : undefined}
        confirmLabel="Delete"
        onConfirm={() => { if (pendingDelete) remove.mutate(pendingDelete.id); }}
      />
    </aside>
  );
}
