"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Plus, Check, ChevronRight, Trash2, ListChecks } from "lucide-react";
import {
  TaskCategory, Priority, TaskStatus,
  type Priority as P, type TaskStatus as TS, type TaskCategory as TC,
} from "@/lib/types";
import { CategoryTile } from "@/components/tasks/CategoryIcon";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { usePlanner } from "@/lib/store";
import { SPRING_POP, TWEEN_FAST } from "@/lib/motion";
import { broadcastInvalidate } from "@/components/providers/QueryProvider";
import { AssignmentsPanel, type TaskAssignment } from "@/components/tasks/AssignmentsPanel";

interface Task {
  id: string;
  category: string;
  title: string;
  notes: string | null;
  priority: string;
  status: string;
  dueDate: string | null;
  locationId: string | null;
  createdAt: string;
  costEstimateUsd?: number | null;
  actualCostUsd?: number | null;
  /** "compass" when Compass auto-added the task. Optional until the API
   *  ships the column — absent means owner-created. */
  source?: string | null;
  assignments?: TaskAssignment[];
}

interface TripData {
  trip: { id: string; name: string; startDate: string };
  locations: Array<{ id: string; name: string; parentId: string | null; status: string; arrivalDate: string | null; departureDate: string | null }>;
}

// Date buckets ordered top → bottom in the rendered list.
type Bucket = "OVERDUE" | "TODAY" | "THIS_WEEK" | "THIS_MONTH" | "PRE_TRIP" | "ON_TRIP" | "POST_TRIP" | "NO_DATE";
const BUCKET_LABEL: Record<Bucket, string> = {
  OVERDUE: "Overdue",
  TODAY: "Today",
  THIS_WEEK: "This week",
  THIS_MONTH: "This month",
  PRE_TRIP: "Before trip",
  ON_TRIP: "On trip",
  POST_TRIP: "After trip",
  NO_DATE: "No date",
};
const BUCKET_ORDER: Bucket[] = ["OVERDUE", "TODAY", "THIS_WEEK", "THIS_MONTH", "PRE_TRIP", "ON_TRIP", "POST_TRIP", "NO_DATE"];

function bucketFor(t: Task, today: Date, tripStart: Date | null, tripEnd: Date | null): Bucket {
  if (!t.dueDate) return "NO_DATE";
  const due = new Date(t.dueDate);
  if (isNaN(due.getTime())) return "NO_DATE";
  const day = (d: Date) => Math.floor(d.getTime() / 86_400_000);
  const dDay = day(due);
  const tDay = day(today);
  if (dDay < tDay) return "OVERDUE";
  if (dDay === tDay) return "TODAY";
  const weekEnd = tDay + 7;
  const monthEnd = tDay + 30;
  if (dDay < weekEnd) return "THIS_WEEK";
  if (dDay < monthEnd) return "THIS_MONTH";
  if (tripStart && due.getTime() < tripStart.getTime()) return "PRE_TRIP";
  if (tripEnd && due.getTime() >= tripEnd.getTime()) return "POST_TRIP";
  if (tripStart && tripEnd && due.getTime() >= tripStart.getTime() && due.getTime() < tripEnd.getTime()) return "ON_TRIP";
  return "NO_DATE";
}

// Urgency ramp: red = overdue, amber = due within a week, ice = due within a
// month. Ice, not cyan — cyan is interaction-only in this app.
function urgencyColor(t: Task, today: Date): "red" | "amber" | "ice" | null {
  if (t.status === "DONE" || !t.dueDate) return null;
  const due = new Date(t.dueDate).getTime();
  const days = Math.ceil((due - today.getTime()) / 86_400_000);
  if (days < 0) return "red";
  if (days <= 7) return "amber";
  if (days <= 30) return "ice";
  return null;
}

export default function TasksPage() {
  const qc = useQueryClient();
  const setHighlight = usePlanner((s) => s.setHighlight);
  const [filterCategory, setFilterCategory] = React.useState<TC | "ALL">("ALL");
  const [showDone, setShowDone] = React.useState(false);
  const [filterPriority, setFilterPriority] = React.useState<P | "ALL">("ALL");
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  // Tasks checked off this session stay visible (dimmed, struck through)
  // even with "show done" off — the row's exit is earned, not instant.
  const [recentlyDone, setRecentlyDone] = React.useState<Set<string>>(new Set());
  const noteDone = React.useCallback((id: string) => {
    setRecentlyDone((s) => new Set(s).add(id));
    // After a beat, let the row leave via AnimatePresence exit.
    window.setTimeout(() => {
      setRecentlyDone((s) => {
        if (!s.has(id)) return s;
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }, 4000);
  }, []);

  const { data: tasks, isLoading } = useQuery<Task[]>({
    queryKey: ["tasks"],
    queryFn: async () => {
      const r = await fetch("/api/tasks");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const { data: trip } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  // Full roster of the active trip — owner + every non-revoked member.
  // The roster endpoint is visible to both the owner AND members of the
  // trip (without tokens), so every person sees every other person's
  // checkoffs on tasks. Distinct from /api/trips/[id]/members, which is
  // owner-only and exposes invite tokens.
  const { data: roster } = useQuery<Array<{ email: string; name: string; isOwner: boolean }>>({
    queryKey: ["roster-current"],
    queryFn: async () => {
      if (!trip?.trip.id) return [];
      const r = await fetch(`/api/trips/${trip.trip.id}/roster`);
      if (!r.ok) return [];
      const j = await r.json();
      return j.roster ?? [];
    },
    enabled: !!trip?.trip.id,
    staleTime: 15_000,
  });

  const today = React.useMemo(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }, []);

  const tripBounds = React.useMemo(() => {
    if (!trip) return { start: null as Date | null, end: null as Date | null };
    const tops = trip.locations.filter((l) => !l.parentId && l.status !== "DROPPED");
    const starts = tops.map((l) => l.arrivalDate ? new Date(l.arrivalDate).getTime() : null).filter((t): t is number => t != null);
    const ends = tops.map((l) => l.departureDate ? new Date(l.departureDate).getTime() : null).filter((t): t is number => t != null);
    return {
      start: starts.length ? new Date(Math.min(...starts)) : null,
      end: ends.length ? new Date(Math.max(...ends)) : null,
    };
  }, [trip]);

  const filtered = React.useMemo(() => {
    if (!tasks) return [];
    return tasks.filter((t) => {
      if (filterCategory !== "ALL" && t.category !== filterCategory) return false;
      if (!showDone && t.status === "DONE" && !recentlyDone.has(t.id)) return false;
      if (filterPriority !== "ALL" && t.priority !== filterPriority) return false;
      return true;
    });
  }, [tasks, filterCategory, showDone, filterPriority, recentlyDone]);

  // Stats — computed off the unfiltered task set so the header reflects the
  // whole picture, not just the current filter.
  const stats = React.useMemo(() => {
    const open = (tasks || []).filter((t) => t.status !== "DONE");
    let overdue = 0, dueWeek = 0, p0 = 0;
    for (const t of open) {
      const u = urgencyColor(t, today);
      if (u === "red") overdue++;
      if (u === "red" || u === "amber") dueWeek++;
      if (t.priority === "P0") p0++;
    }
    return { open: open.length, overdue, dueWeek, p0 };
  }, [tasks, today]);

  const grouped = React.useMemo(() => {
    const m = new Map<Bucket, Task[]>();
    for (const t of filtered) {
      const b = bucketFor(t, today, tripBounds.start, tripBounds.end);
      const arr = m.get(b) ?? [];
      arr.push(t);
      m.set(b, arr);
    }
    // Sort each bucket by dueDate ASC (overdue oldest first), then priority.
    for (const arr of m.values()) {
      arr.sort((a, b) => {
        const ad = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY;
        const bd = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY;
        if (ad !== bd) return ad - bd;
        return a.priority.localeCompare(b.priority);
      });
    }
    return m;
  }, [filtered, today, tripBounds]);

  const create = useMutation({
    mutationFn: async (body: Partial<Task>) => {
      const r = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    // Optimistic append: the new row appears the instant you hit Enter.
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const prev = qc.getQueryData<Task[]>(["tasks"]);
      const tmp: Task = {
        id: `tmp-${Date.now()}`,
        category: body.category ?? "MISC",
        title: body.title ?? "",
        notes: null,
        priority: body.priority ?? "P1",
        status: "TODO",
        dueDate: null,
        locationId: null,
        createdAt: new Date().toISOString(),
      };
      if (prev) qc.setQueryData<Task[]>(["tasks"], [tmp, ...prev]);
      return { prev };
    },
    onError: (e: any, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["tasks"], ctx.prev);
      toast.error(`Add failed: ${e.message}`);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
      broadcastInvalidate([["tasks"], ["budget"]]);
    },
  });

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col gap-4 px-4 py-5 md:px-6 md:py-6">
      {/* Header — eyebrow, title, and the ops-deck stat strip */}
      <header>
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="text-eyebrow">tasks</p>
            <h1 className="mt-1 flex items-center gap-2 text-xl text-text">
              <ListChecks className="h-4 w-4 text-accent-cyan" /> Pre-trip + on-trip prep
            </h1>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-4 divide-x divide-line overflow-hidden surface-panel">
          <DeckCell label="open" value={stats.open} />
          <DeckCell label="overdue" value={stats.overdue} tone={stats.overdue > 0 ? "red" : undefined} />
          <DeckCell label="due 7d" value={stats.dueWeek} tone={stats.dueWeek > 0 ? "amber" : undefined} />
          <DeckCell label="p0 open" value={stats.p0} />
        </div>
      </header>

      <QuickAdd onSubmit={(t) => create.mutate(t)} />

      <Filters
        category={filterCategory} setCategory={setFilterCategory}
        showDone={showDone} setShowDone={setShowDone}
        priority={filterPriority} setPriority={setFilterPriority}
        tasks={tasks ?? []}
      />

      <div className="flex-1 overflow-y-auto pb-6">
        {isLoading ? (
          <TaskListSkeleton />
        ) : filtered.length === 0 ? (
          <EmptyState
            className="mt-2"
            eyebrow={tasks && tasks.length > 0 ? "No tasks match" : "No tasks yet"}
            body={tasks && tasks.length > 0
              ? "Clear a filter above, or add a task."
              : "Add your first task above — or ask Compass to generate your prep list."}
            action={
              <Button size="sm" onClick={() => window.dispatchEvent(new Event("gp:focus-task-add"))}>
                <Plus className="h-3 w-3" /> Add task
              </Button>
            }
          />
        ) : (
          <div className="space-y-5">
            {BUCKET_ORDER.map((b) => {
              const arr = grouped.get(b);
              if (!arr || arr.length === 0) return null;
              return (
                <section key={b}>
                  <div className="mb-1.5 flex items-center gap-2">
                    {/* NOTE: role class concatenated outside cn() — tailwind-merge
                        treats .text-label as a color and would drop it. */}
                    <span className={"text-label " + (
                      b === "OVERDUE" ? "text-accent-red" :
                      b === "TODAY" ? "text-accent-ice" :
                      b === "THIS_WEEK" ? "text-accent-amber" : "text-text-muted"
                    )}>{BUCKET_LABEL[b]}</span>
                    <span className="text-micro tabular-nums text-text-dim">{arr.length}</span>
                    <span className="h-px flex-1 bg-line" aria-hidden />
                  </div>
                  <ul className="space-y-1">
                    <AnimatePresence initial={false}>
                      {arr.map((t) => (
                        <TaskRow
                          key={t.id}
                          task={t}
                          today={today}
                          locations={trip?.locations ?? []}
                          expanded={expandedId === t.id}
                          onToggle={() => setExpandedId((x) => (x === t.id ? null : t.id))}
                          onHighlight={() => t.locationId && setHighlight(t.locationId)}
                          onCompleted={noteDone}
                          tripId={trip?.trip.id ?? ""}
                          roster={roster ?? []}
                        />
                      ))}
                    </AnimatePresence>
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** One cell of the header stat strip. Numerals stay ink unless the count
 *  actually demands attention — color is meaning, not decoration. */
function DeckCell({ label, value, tone }: { label: string; value: number; tone?: "red" | "amber" }) {
  return (
    <div className="px-4 py-2.5">
      <p className="text-label text-text-dim">{label}</p>
      {/* Role class outside cn() — tailwind-merge would eat .text-display. */}
      <p className={"text-display mt-0.5 text-[24px] " + (
        tone === "red" ? "text-accent-red" : tone === "amber" ? "text-accent-amber" : "text-text"
      )}>
        {value}
      </p>
    </div>
  );
}

/** Ghost rows while the first fetch is in flight — never flash the empty state. */
function TaskListSkeleton() {
  return (
    <div className="space-y-1">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="flex h-11 items-center gap-3 rounded-md border border-line bg-bg-raised px-3">
          <Skeleton className="h-4 w-4 rounded-sm" />
          <Skeleton className="h-6 w-6 rounded-sm" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

function QuickAdd({ onSubmit }: { onSubmit: (t: Partial<Task>) => void }) {
  const [v, setV] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const focus = () => inputRef.current?.focus();
    window.addEventListener("gp:focus-task-add", focus);
    return () => window.removeEventListener("gp:focus-task-add", focus);
  }, []);
  const submit = () => {
    if (!v.trim()) return;
    let cat: TC = "MISC";
    let title = v.trim();
    const m = title.match(/^\/(\w+)\s+(.+)$/);
    if (m) {
      const tag = m[1].toUpperCase();
      if ((TaskCategory as readonly string[]).includes(tag)) {
        cat = tag as TC;
        title = m[2];
      }
    }
    let priority: P = "P1";
    if (/!{2,}/.test(title)) { priority = "P0"; title = title.replace(/!+/g, "").trim(); }
    onSubmit({ category: cat, title, priority });
    setV("");
  };
  return (
    <div className="flex gap-2">
      <div className="relative flex-1">
        <Input
          ref={inputRef}
          className="pr-24"
          placeholder="/visa Egypt research single-entry rules"
          value={v}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } }}
        />
        <span
          className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1"
          title="Prefix a category — /visa /flight /hostel … Append !! for P0."
        >
          <kbd className="rounded-sm border border-line bg-bg-raised px-1 py-px text-micro text-text-dim">/cat</kbd>
          <kbd className="rounded-sm border border-line bg-bg-raised px-1 py-px text-micro text-text-dim">!!</kbd>
        </span>
      </div>
      <Button onClick={submit}><Plus className="h-3 w-3" /> Add</Button>
    </div>
  );
}

function Filters({
  category, setCategory, showDone, setShowDone, priority, setPriority, tasks,
}: {
  category: TC | "ALL"; setCategory: (v: TC | "ALL") => void;
  showDone: boolean; setShowDone: (v: boolean) => void;
  priority: P | "ALL"; setPriority: (v: P | "ALL") => void;
  tasks: Task[];
}) {
  // Per-category counts so the pills are scannable.
  const counts = React.useMemo(() => {
    const m: Record<string, number> = {};
    for (const t of tasks) {
      if (t.status === "DONE") continue;
      m[t.category] = (m[t.category] ?? 0) + 1;
    }
    return m;
  }, [tasks]);

  return (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-1.5 border-b border-line bg-bg-base pb-3">
      <Button variant="chip" data-active={category === "ALL"} onClick={() => setCategory("ALL")} className="uppercase">
        {`ALL · ${tasks.filter((t) => t.status !== "DONE").length}`}
      </Button>
      {TaskCategory.map((c) => {
        const n = counts[c] ?? 0;
        if (n === 0 && category !== c) return null;
        return (
          <Button
            key={c}
            variant="chip"
            data-active={category === c}
            onClick={() => setCategory(category === c ? "ALL" : c)}
            className="uppercase"
          >
            {`${c} · ${n}`}
          </Button>
        );
      })}
      {/* Priority — one labeled segmented control instead of three loose pills. */}
      <div className="mx-1 inline-flex items-center overflow-hidden rounded-full border border-line">
        <span className="border-r border-line px-2 py-1 text-micro uppercase text-text-dim">pri</span>
        {Priority.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPriority(priority === p ? "ALL" : p)}
            className={"text-label " + cn(
              "px-2.5 py-1 transition-colors duration-fast ease-out",
              p !== "P0" && "border-l border-line",
              priority === p ? "bg-accent-cyan/10 text-accent-cyan" : "text-text-muted hover:text-text",
            )}
          >
            {p}
          </button>
        ))}
      </div>
      <Button
        variant="chip"
        data-active={showDone}
        onClick={() => setShowDone(!showDone)}
        className="ml-auto uppercase data-[active=true]:border-accent-mint/40 data-[active=true]:bg-accent-mint/10 data-[active=true]:text-accent-mint"
      >
        Show done
      </Button>
    </div>
  );
}

function TaskRow({
  task, today, locations, expanded, onToggle, onHighlight, onCompleted, tripId, roster,
}: {
  task: Task;
  today: Date;
  locations: Array<{ id: string; name: string }>;
  expanded: boolean;
  onToggle: () => void;
  onHighlight: () => void;
  onCompleted: (id: string) => void;
  tripId: string;
  roster: Array<{ email: string; name: string; isOwner: boolean }>;
}) {
  const qc = useQueryClient();
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const patch = useMutation({
    mutationFn: async (body: Partial<Task>) => {
      const r = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    // Optimistic update so checkbox toggle is instant.
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const prev = qc.getQueryData<Task[]>(["tasks"]);
      if (prev) {
        qc.setQueryData<Task[]>(["tasks"], prev.map((t) => t.id === task.id ? { ...t, ...body } as Task : t));
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["tasks"], ctx.prev);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
      broadcastInvalidate([["tasks"], ["budget"]]);
    },
  });
  const remove = useMutation({
    mutationFn: async () => {
      const r = await fetch(`/api/tasks/${task.id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    // Optimistic removal — the row leaves immediately, rolls back on error.
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const prev = qc.getQueryData<Task[]>(["tasks"]);
      if (prev) qc.setQueryData<Task[]>(["tasks"], prev.filter((t) => t.id !== task.id));
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(["tasks"], ctx.prev);
      toast.error("Delete failed");
    },
    onSuccess: () => {
      toast.success("Task deleted");
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
      broadcastInvalidate([["tasks"], ["budget"]]);
    },
  });

  const done = task.status === "DONE";
  const isCompass = task.source === "compass";
  const urgency = urgencyColor(task, today);
  const dueDays = task.dueDate
    ? Math.ceil((new Date(task.dueDate).getTime() - today.getTime()) / 86_400_000)
    : null;
  const location = task.locationId ? locations.find((l) => l.id === task.locationId) : null;
  const cost = task.actualCostUsd ?? task.costEstimateUsd;
  const costLabel = cost != null
    ? task.actualCostUsd != null
      ? `$${Math.round(task.actualCostUsd)}` // actual paid
      : `~$${Math.round(task.costEstimateUsd!)}` // estimate
    : null;

  const toggleDone = () => {
    if (done) {
      patch.mutate({ status: "TODO" });
      return;
    }
    patch.mutate({ status: "DONE" });
    onCompleted(task.id);
    toast.success("done", {
      action: { label: "undo", onClick: () => patch.mutate({ status: "TODO" }) },
    });
  };

  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: done ? 0.45 : 1, y: 0 }}
      exit={{ opacity: 0, height: 0, marginBottom: -4, transition: TWEEN_FAST }}
      transition={TWEEN_FAST}
      className={cn(
        "overflow-hidden rounded-md border border-line border-l-2 bg-bg-raised transition-colors duration-fast ease-out",
        urgency === "red" && !done ? "border-l-accent-red" :
        urgency === "amber" && !done ? "border-l-accent-amber" : "border-l-line-strong",
      )}
    >
      <div className={cn(
        "group flex h-11 items-center gap-2.5 px-3 transition-colors duration-fast ease-out",
        !expanded && "hover:bg-bg-hover",
      )}>
        <button
          aria-label="Toggle done"
          onClick={toggleDone}
          className={cn(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border transition-colors duration-fast ease-out",
            done
              ? "border-accent-mint bg-accent-mint text-bg-base"
              : "border-line-strong hover:border-accent-mint/60",
          )}
        >
          {done && (
            <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={SPRING_POP}>
              <Check className="h-3 w-3" strokeWidth={3} />
            </motion.span>
          )}
        </button>

        <CategoryTile category={task.category} compass={isCompass} />

        <button onClick={onToggle} title={task.title} className="min-w-0 flex-1 text-left">
          <span
            className={cn(
              "relative inline-block max-w-full truncate align-middle text-sm text-text",
              "after:absolute after:left-0 after:top-1/2 after:h-px after:w-full after:origin-left after:bg-text-muted after:transition-transform after:duration-med after:ease-out after:content-['']",
              done ? "text-text-muted after:scale-x-100" : "after:scale-x-0",
            )}
          >
            {task.title}
          </span>
        </button>

        {/* Right cluster — one calm mono line: @place · cost · T-count · pri */}
        <span className="flex shrink-0 items-center gap-1.5 text-micro tabular-nums text-text-dim">
          {location && (
            <>
              <button
                type="button"
                onClick={onHighlight}
                className="max-w-[110px] truncate normal-case text-text-dim transition-colors duration-fast ease-out hover:text-accent-cyan"
                title={`Highlight ${location.name} on the map`}
              >
                @{location.name}
              </button>
              <span aria-hidden>·</span>
            </>
          )}
          {costLabel && (
            <>
              <span>{costLabel}</span>
              <span aria-hidden>·</span>
            </>
          )}
          {dueDays != null && (
            <>
              <span
                className={cn(
                  urgency === "red" ? "text-accent-red" :
                  urgency === "amber" ? "text-accent-amber" :
                  urgency === "ice" ? "text-accent-ice" : "text-text-dim",
                )}
                title={task.dueDate ?? ""}
              >
                {dueDays < 0 ? `${Math.abs(dueDays)}d ago` : dueDays === 0 ? "today" : `T-${dueDays}d`}
              </span>
              <span aria-hidden>·</span>
            </>
          )}
          <span className={cn("uppercase", task.priority === "P0" ? "text-text-muted" : "text-text-dim")}>
            {task.priority}
          </span>
        </span>

        <button onClick={onToggle} className="text-text-dim transition-colors duration-fast ease-out hover:text-text" aria-label="Expand">
          <ChevronRight className={cn("h-3.5 w-3.5 transition-transform duration-fast ease-out", expanded && "rotate-90")} />
        </button>
      </div>

      {/* Expand via grid-template-rows 0fr→1fr — GPU-cheap, no per-frame
          height layout thrash, honors the global reduced-motion CSS. */}
      <div
        className="grid transition-[grid-template-rows] duration-med ease-out"
        style={{ gridTemplateRows: expanded ? "1fr" : "0fr" }}
        inert={!expanded}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-2 border-t border-line bg-bg-base px-3 py-3">
            {isCompass && (
              <p className="text-micro uppercase text-accent-violet/80">Added by Compass</p>
            )}
            <Textarea
              placeholder="Notes…"
              defaultValue={task.notes || ""}
              onBlur={(e) => {
                if (e.target.value !== (task.notes || "")) patch.mutate({ notes: e.target.value || null } as any);
              }}
            />
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="mb-1 text-label text-text-dim">Due</p>
                <Input
                  type="date"
                  defaultValue={task.dueDate?.slice(0, 10) || ""}
                  // Commit on blur / Enter — never PATCH per keystroke while typing.
                  onBlur={(e) => {
                    const v = e.target.value || null;
                    if (v !== (task.dueDate?.slice(0, 10) ?? null)) patch.mutate({ dueDate: v } as any);
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                />
              </div>
              <div>
                <p className="mb-1 text-label text-text-dim">Location</p>
                <select
                  className="h-8 w-full rounded-md border border-line bg-bg-raised px-2 text-xs text-text"
                  value={task.locationId ?? ""}
                  onChange={(e) => patch.mutate({ locationId: e.target.value || null } as any)}
                >
                  <option value="">—</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="mb-1 text-label text-text-dim">Est cost USD</p>
                <Input
                  type="number"
                  inputMode="decimal"
                  defaultValue={task.costEstimateUsd ?? ""}
                  placeholder="visa fee, vaccine, etc"
                  onBlur={(e) => {
                    const n = e.target.value === "" ? null : parseFloat(e.target.value);
                    if (n !== task.costEstimateUsd) patch.mutate({ costEstimateUsd: n as any });
                  }}
                />
              </div>
              <div>
                <p className="mb-1 text-label text-text-dim">Actual paid USD</p>
                <Input
                  type="number"
                  inputMode="decimal"
                  defaultValue={task.actualCostUsd ?? ""}
                  placeholder="once you've paid"
                  onBlur={(e) => {
                    const n = e.target.value === "" ? null : parseFloat(e.target.value);
                    if (n !== task.actualCostUsd) patch.mutate({ actualCostUsd: n as any });
                  }}
                />
              </div>
            </div>
            {/* Status: the checkbox owns TODO/DONE; the select exists for
                DOING/BLOCKED. Priority: one chip per level. */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-label text-text-dim">Status</span>
              <select
                className="h-7 rounded-md border border-line bg-bg-raised px-2 text-label text-text"
                value={task.status}
                onChange={(e) => patch.mutate({ status: e.target.value as TS })}
              >
                {TaskStatus.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <span className="ml-3 text-label text-text-dim">Priority</span>
              {Priority.map((p) => (
                <Button
                  key={p}
                  variant="chip"
                  data-active={task.priority === p}
                  onClick={() => patch.mutate({ priority: p })}
                  className="uppercase"
                >
                  {p}
                </Button>
              ))}
            </div>
            {(roster.length > 1 || (task.assignments && task.assignments.length > 0)) && (
              <AssignmentsPanel
                taskId={task.id}
                tripId={tripId}
                isOwner={true}
                assignments={task.assignments ?? []}
                roster={roster}
              />
            )}
            <div className="flex justify-end pt-1">
              <Button variant="danger" size="sm" onClick={() => setConfirmingDelete(true)}>
                <Trash2 className="h-3 w-3" /> Delete
              </Button>
              <ConfirmDialog
                open={confirmingDelete}
                onOpenChange={setConfirmingDelete}
                title="Delete task?"
                description={`“${task.title}” will be removed for everyone on the trip.`}
                confirmLabel="Delete"
                onConfirm={() => remove.mutate()}
              />
            </div>
          </div>
        </div>
      </div>
    </motion.li>
  );
}
