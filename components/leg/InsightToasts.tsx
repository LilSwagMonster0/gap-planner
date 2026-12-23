"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { X, AlertTriangle, Sparkles, Calendar, GitBranch, Wallet, Lightbulb } from "lucide-react";
import { SPRING_UI, TWEEN_FAST } from "@/lib/motion";
import { broadcastInvalidate } from "@/components/providers/QueryProvider";
import { cn } from "@/lib/utils";

interface Insight {
  id: string;
  locationId: string | null;
  kind: "deadline" | "gap" | "tip" | "warning" | "budget" | "route";
  severity: "low" | "med" | "high";
  title: string;
  body: string;
  action: string | null;
  actionUrl: string | null;
  createdAt: string;
}

const KIND_ICON: Record<Insight["kind"], React.ElementType> = {
  deadline: Calendar,
  gap: GitBranch,
  tip: Lightbulb,
  warning: AlertTriangle,
  budget: Wallet,
  route: Sparkles,
};

const SEVERITY_RANK: Record<Insight["severity"], number> = { high: 0, med: 1, low: 2 };

// Border + text only — the glass surface owns the background.
const SEVERITY_TONE: Record<Insight["severity"], string> = {
  high: "border-accent-red/50 text-accent-red",
  med: "border-accent-amber/50 text-accent-amber",
  low: "border-line text-text-muted",
};

/**
 * Demoted per the clutter audit: shows ONE toast (highest severity, newest)
 * plus a count chip — the full list lives in the nav InsightsBell, which is
 * the canonical insights surface. Shares the global ["insights"] cache with
 * the bell instead of running its own poll under a second key.
 */
export function InsightToasts({ locationId }: { locationId?: string }) {
  const qc = useQueryClient();
  const { data: scoped } = useQuery<{ insights: Insight[] }, Error, Insight[]>({
    queryKey: ["insights"],
    queryFn: async () => {
      const r = await fetch("/api/insights");
      if (!r.ok) return { insights: [] };
      return r.json();
    },
    refetchInterval: 30_000,
    select: (d) => {
      const all = d?.insights ?? [];
      const mine = locationId ? all.filter((i) => i.locationId === locationId) : all;
      return mine.slice().sort((a, b) => {
        const s = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
        return s !== 0 ? s : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
    },
  });

  const dismiss = useMutation({
    mutationFn: async (id: string) => {
      await fetch(`/api/insights/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dismissed: true }),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insights"] });
      broadcastInvalidate([["insights"]]);
    },
  });

  const insights = scoped ?? [];
  const top = insights[0] ?? null;
  const overflow = insights.length - (top ? 1 : 0);
  const Icon = top ? (KIND_ICON[top.kind] ?? Sparkles) : Sparkles;

  return (
    <div className="pointer-events-none absolute right-3 top-20 z-20 flex w-[18rem] flex-col items-end gap-1.5 md:right-6">
      <AnimatePresence initial={false}>
        {top && (
          <motion.div
            key={top.id}
            layout
            initial={{ opacity: 0, x: 24, scale: 0.97 }}
            animate={{ opacity: 1, x: 0, scale: 1, transition: SPRING_UI }}
            exit={{ opacity: 0, x: 24, scale: 0.97, transition: TWEEN_FAST }}
            className={cn(
              "pointer-events-auto w-full surface-glass p-3 text-xs",
              SEVERITY_TONE[top.severity],
            )}
          >
            <div className="flex items-start gap-2">
              <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-label opacity-70">
                    {top.kind}{top.severity === "high" ? " · urgent" : ""}
                  </p>
                  <button
                    type="button"
                    onClick={() => dismiss.mutate(top.id)}
                    className="rounded p-0.5 opacity-60 transition-opacity duration-fast hover:opacity-100"
                    title="Dismiss"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <p className="mt-0.5 text-sm font-medium text-text">{top.title}</p>
                <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-text-muted">
                  {top.body}
                </p>
                {top.action && (
                  top.actionUrl ? (
                    <Link
                      href={top.actionUrl}
                      className="mt-2 inline-block rounded-md border border-accent-cyan/40 bg-accent-cyan/10 px-2 py-0.5 text-label text-accent-cyan hover:bg-accent-cyan/20"
                    >
                      {top.action} →
                    </Link>
                  ) : (
                    <p className="mt-1 text-label text-accent-cyan">→ {top.action}</p>
                  )
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {overflow > 0 && (
        <p className="pointer-events-auto rounded-md border border-line bg-bg-raised/70 px-2 py-1 text-label text-text-dim">
          +{overflow} more in the bell ↑
        </p>
      )}
    </div>
  );
}
