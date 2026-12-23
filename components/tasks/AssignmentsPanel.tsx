"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, DollarSign } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface TaskAssignment {
  id: string;
  taskId: string;
  byEmail: string;
  byName: string | null;
  completedAt: string | null;
  paidUsd: number | null;
}

interface WhoAmI {
  mode: "owner" | "member";
  tripId: string;
  tripName: string;
  memberEmail: string | null;
}

interface RosterEntry {
  email: string;
  name: string;
  isOwner: boolean;
}

interface Props {
  taskId: string;
  tripId: string;
  isOwner: boolean;
  assignments: TaskAssignment[];
  /** Full roster — owner + every non-revoked member. Visible to both owner
   *  and members of THIS trip so everyone sees everyone's checkoffs. */
  roster: RosterEntry[];
}

// Client bundle: NEXT_PUBLIC_* is inlined at build time (see lib/owner.ts).
const OWNER_EMAIL = (process.env.NEXT_PUBLIC_OWNER_EMAIL || "owner@example.com").toLowerCase();
const OWNER_NAME = process.env.NEXT_PUBLIC_OWNER_NAME || "Owner";

function shortName(byEmail: string, byName: string | null): string {
  if (byName) return byName;
  if (byEmail === OWNER_EMAIL) return OWNER_NAME;
  return byEmail.split("@")[0];
}
function initials(name: string): string {
  return name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
}

// Renders one row per (owner + every non-revoked member). The current
// viewer's row has live inputs; the others are read-only.
export function AssignmentsPanel({ taskId, isOwner, assignments, roster }: Props) {
  const qc = useQueryClient();
  const { data: who } = useQuery<WhoAmI>({
    queryKey: ["whoami"],
    queryFn: () => fetch("/api/whoami").then((r) => r.json()),
    staleTime: 30_000,
  });
  const myEmail = who?.mode === "member" ? who.memberEmail : OWNER_EMAIL;
  // roster comes already-shaped from /api/trips/[id]/roster — owner + members

  const byEmail = React.useMemo(() => {
    const m = new Map<string, TaskAssignment>();
    for (const a of assignments) m.set(a.byEmail, a);
    return m;
  }, [assignments]);

  const save = useMutation({
    mutationFn: async (body: { done?: boolean; paidUsd?: number | null }) => {
      const r = await fetch(`/api/tasks/${taskId}/assignments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error((await r.text()).slice(0, 200));
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
    },
    onError: (e: Error) => toast.error(`Save failed: ${e.message}`),
  });

  const doneCount = roster.filter((r) => byEmail.get(r.email)?.completedAt).length;
  const totalPaid = roster.reduce((s, r) => s + (byEmail.get(r.email)?.paidUsd ?? 0), 0);

  return (
    <div className="rounded-md border border-line/60 bg-bg-base/40 p-2.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <p className="text-label text-text-dim">
          team checkoffs
        </p>
        <p className="font-mono text-[10px] tabular-nums text-text-muted">
          {doneCount}/{roster.length} done · ${Math.round(totalPaid)} spent
        </p>
      </div>
      <ul className="space-y-1">
        {roster.map((r) => {
          const a = byEmail.get(r.email);
          const done = !!a?.completedAt;
          const isMe = r.email === myEmail;
          const paid = a?.paidUsd ?? null;
          return (
            <li
              key={r.email}
              className={cn(
                "flex items-center gap-2 rounded-md border px-2 py-1.5",
                isMe ? "border-accent-cyan/30 bg-accent-cyan/5" : "border-line/40",
              )}
            >
              <button
                aria-label={`Toggle done for ${r.name}`}
                disabled={!isMe || save.isPending}
                onClick={() => save.mutate({ done: !done })}
                className={cn(
                  "h-4 w-4 shrink-0 rounded-sm border flex items-center justify-center transition-colors",
                  done
                    ? "border-accent-mint bg-accent-mint/20 text-accent-mint"
                    : "border-line",
                  !isMe && "opacity-60 cursor-default",
                )}
                title={isMe ? "Check yourself off" : `Only ${r.name} can toggle this`}
              >
                {done && <Check className="h-2.5 w-2.5" />}
              </button>
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-line text-[10px] font-mono text-text">
                {initials(r.name)}
              </span>
              <span className="min-w-0 flex-1 text-xs text-text">
                <span className="block truncate">
                  {r.name}
                  {r.isOwner && <span className="ml-1 font-mono text-[10px] text-text-dim">(owner)</span>}
                  {isMe && <span className="ml-1 font-mono text-[10px] text-accent-cyan">you</span>}
                </span>
                {a && <span className="block text-[10px] text-accent-cyan">{isMe ? "Assigned to you" : "Assigned"}</span>}
              </span>
              <div className="flex items-center gap-1">
                <DollarSign className="h-3 w-3 text-text-dim" />
                {isMe ? (
                  <Input
                    type="number"
                    inputMode="decimal"
                    placeholder="0"
                    defaultValue={paid ?? ""}
                    className="h-6 w-20 px-1.5 text-right text-xs"
                    onBlur={(e) => {
                      const raw = e.target.value.trim();
                      const next = raw === "" ? null : Number(raw);
                      if (next !== null && (Number.isNaN(next) || next < 0)) {
                        toast.error("Paid must be a non-negative number");
                        return;
                      }
                      if (next !== paid) save.mutate({ paidUsd: next });
                    }}
                  />
                ) : (
                  <span className="font-mono text-[11px] tabular-nums text-text-muted">
                    {paid != null ? `$${Math.round(paid)}` : "—"}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {roster.length === 1 && (
        <p className="mt-1 font-mono text-[10px] tracking-[.08em] text-text-dim">
          No buddies on this trip yet. Add them from the trip dropdown → Share.
        </p>
      )}
    </div>
  );
}
