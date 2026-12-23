"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Bell, X, AlertTriangle, Calendar, Lightbulb, Sparkles, Wallet, GitBranch } from "lucide-react";
import { cn } from "@/lib/utils";
import { popIn } from "@/lib/motion";
import { broadcastInvalidate } from "@/components/providers/QueryProvider";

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
  deadline: Calendar, gap: GitBranch, tip: Lightbulb,
  warning: AlertTriangle, budget: Wallet, route: Sparkles,
};
const SEVERITY_RANK: Record<Insight["severity"], number> = { high: 0, med: 1, low: 2 };
const SEVERITY_TONE: Record<Insight["severity"], string> = {
  high: "border-accent-red/50 bg-accent-red/10 text-accent-red",
  med: "border-accent-amber/40 bg-accent-amber/10 text-accent-amber",
  low: "border-line text-text-muted",
};

// Global insights bell — THE single insights surface app-wide (home and the
// leg page defer to it; their duplicate lists were removed). Click → popover
// lists all active insights sorted by severity, each with dismiss + action.
export function InsightsBell() {
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  const { data } = useQuery<{ insights: Insight[] }>({
    queryKey: ["insights"],
    queryFn: async () => {
      const r = await fetch("/api/insights");
      if (!r.ok) return { insights: [] };
      return r.json();
    },
    refetchInterval: 30_000,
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

  // Click outside closes
  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open]);

  const insights = (data?.insights ?? []).slice().sort((a, b) => {
    const s = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (s !== 0) return s;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
  const high = insights.filter((i) => i.severity === "high").length;
  const total = insights.length;

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`Insights: ${total} active${high > 0 ? `, ${high} urgent` : ""}`}
        className={cn(
          "relative flex items-center gap-1.5 rounded-md border p-1.5 transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cyan/40",
          high > 0
            ? "border-accent-red/40 bg-accent-red/10 text-accent-red"
            : total > 0
              ? "border-line bg-bg-raised/85 text-text-muted hover:bg-bg-hover hover:text-text"
              : "border-line bg-bg-raised/85 text-text-dim hover:bg-bg-hover",
        )}
        title={`${total} active insight${total === 1 ? "" : "s"}${high > 0 ? `, ${high} urgent` : ""}`}
      >
        <Bell className="h-3.5 w-3.5" />
        {total > 0 && (
          <span className="font-mono text-[10px] tabular-nums">
            {total}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            variants={popIn}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="surface-float absolute right-0 top-[calc(100%+8px)] z-50 w-[24rem] max-w-[calc(100vw-2rem)] origin-top-right overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-line px-3 py-2">
              <p className="text-label text-text-dim">
                insights · {total}
              </p>
              <button onClick={() => setOpen(false)} className="text-text-dim hover:text-text">
                <X className="h-3 w-3" />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto">
              {insights.length === 0 ? (
                <p className="px-4 py-8 text-center text-xs text-text-dim">
                  No insights right now. Compass will push them as they come up.
                </p>
              ) : (
                <ul className="divide-y divide-line/50">
                  {insights.map((ins) => {
                    const Icon = KIND_ICON[ins.kind] ?? Sparkles;
                    return (
                      <li key={ins.id} className={cn("p-3 text-xs", SEVERITY_TONE[ins.severity])}>
                        <div className="flex items-start gap-2">
                          <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <p className="text-label opacity-80">
                                {ins.kind}{ins.severity === "high" ? " · urgent" : ""}
                              </p>
                              <button
                                type="button"
                                onClick={() => dismiss.mutate(ins.id)}
                                className="rounded p-0.5 opacity-60 hover:opacity-100"
                                title="Dismiss"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                            <p className="mt-0.5 text-sm font-medium text-text">{ins.title}</p>
                            <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-text-muted">
                              {ins.body}
                            </p>
                            {ins.action && (
                              ins.actionUrl ? (
                                <Link
                                  href={ins.actionUrl}
                                  onClick={() => setOpen(false)}
                                  className="text-label mt-2 inline-block rounded-md border border-accent-cyan/40 bg-accent-cyan/10 px-2 py-0.5 text-accent-cyan transition-colors duration-fast ease-out hover:bg-accent-cyan/20"
                                >
                                  {ins.action} →
                                </Link>
                              ) : (
                                <p className="text-label mt-1 text-accent-cyan">
                                  → {ins.action}
                                </p>
                              )
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
