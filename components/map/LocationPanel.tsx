"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RadarLoader } from "@/components/ui/loader";
import { X, Trash2, Compass } from "lucide-react";
import Link from "next/link";
import { LocationStatus, type LocationStatus as LS, CATEGORY_ICON, type Stay } from "@/lib/types";
import { formatDateRange, formatUsd, safeJSON } from "@/lib/utils";
import { usePlanner } from "@/lib/store";
import { panelSlide } from "@/lib/motion";
import { toast } from "sonner";
import { motion } from "framer-motion";

interface LocationDetail {
  id: string;
  name: string;
  countryCode: string;
  lat: number; lng: number;
  status: LS;
  description: string | null;
  arrivalDate: string | null;
  departureDate: string | null;
  parentId: string | null;
  hostelLinks: string | null;
  workawayLinks: string | null;
  photos: string | null;
  weatherSummary: string | null;
  visaNote: string | null;
  foodCostNote: string | null;
  children: Array<{ id: string; name: string; arrivalDate: string | null; departureDate: string | null }>;
  tasks: Array<{ id: string; title: string; category: string; status: string; priority: string }>;
}

// NOTE: exit animation requires the PARENT (map/page.tsx) to own
// <AnimatePresence> around the conditional render with a stable key.
export function LocationPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const select = usePlanner((s) => s.selectLocation);
  const [confirmingDrop, setConfirmingDrop] = React.useState(false);
  const { data, isLoading, error } = useQuery<LocationDetail>({
    queryKey: ["location", id],
    queryFn: async () => {
      const r = await fetch(`/api/locations/${id}`);
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  // Optimistic: status clicks / date commits reflect instantly in the panel
  // AND on the map (the ["trip"] cache feeds the dots), rollback on error.
  const patch = useMutation({
    mutationFn: async (body: Partial<LocationDetail>) => {
      const r = await fetch(`/api/locations/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: ["location", id] });
      const prevLoc = qc.getQueryData<LocationDetail>(["location", id]);
      const prevTrip = qc.getQueryData<unknown>(["trip"]);
      qc.setQueryData<LocationDetail>(["location", id], (d) => (d ? { ...d, ...body } : d));
      qc.setQueryData<any>(["trip"], (t: any) =>
        t?.locations
          ? { ...t, locations: t.locations.map((l: any) => (l.id === id ? { ...l, ...body } : l)) }
          : t,
      );
      return { prevLoc, prevTrip };
    },
    onError: (e: any, _body, ctx) => {
      if (ctx?.prevLoc) qc.setQueryData(["location", id], ctx.prevLoc);
      if (ctx?.prevTrip !== undefined) qc.setQueryData(["trip"], ctx.prevTrip);
      toast.error(`Save failed: ${e.message}`);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["location", id] });
      qc.invalidateQueries({ queryKey: ["trip"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
    },
  });

  const drop = useMutation({
    mutationFn: async () => {
      const r = await fetch(`/api/locations/${id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: () => {
      toast.success("Marked as dropped (history preserved)");
      onClose();
      qc.invalidateQueries({ queryKey: ["trip"] });
      qc.invalidateQueries({ queryKey: ["budget"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
    },
  });

  return (
    <motion.aside
      variants={panelSlide}
      initial="hidden"
      animate="visible"
      exit="exit"
      className="absolute right-0 top-0 z-20 flex h-full w-full max-w-[480px] flex-col border-l border-line bg-bg-base/95 backdrop-blur-md md:max-w-[480px]"
    >
      <div className="flex items-start justify-between border-b border-line px-4 py-3">
        <div className="min-w-0">
          <div className="text-label text-text-dim">{data?.countryCode || "—"}</div>
          <div className="mt-0.5 truncate text-base font-medium text-text">{data?.name || (isLoading ? "…" : "Location")}</div>
          <div className="mt-1 text-xs text-text-muted">
            {data && formatDateRange(data.arrivalDate, data.departureDate)}
          </div>
          {data && !data.parentId && (
            <Link
              href={`/leg/${data.id}`}
              className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[.14em] text-accent-cyan hover:underline"
              title="Compass narrates city-by-city, animating the map as it goes"
            >
              <Compass className="h-3 w-3" /> Deep dive
            </Link>
          )}
        </div>
        <button onClick={onClose} className="rounded-md p-1 text-text-muted hover:bg-line hover:text-text">
          <X className="h-4 w-4" />
        </button>
      </div>

      {error ? (
        <div className="px-4 py-6 text-sm text-accent-red">Failed to load: {String((error as Error).message)}</div>
      ) : !data ? (
        <div className="relative flex-1">
          <RadarLoader size="sm" label="Loading location…" className="absolute inset-0" />
        </div>
      ) : (
        <Tabs defaultValue="overview" className="flex flex-1 flex-col overflow-hidden">
          <TabsList className="mx-3 mt-3 self-start">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="subs">Cities</TabsTrigger>
            <TabsTrigger value="tasks">Tasks</TabsTrigger>
          </TabsList>

          <div className="flex-1 overflow-y-auto px-4 pb-6">
            <TabsContent value="overview" className="space-y-3">
              <Field label="Status">
                <div className="flex flex-wrap gap-1">
                  {LocationStatus.filter((s) => s !== "DROPPED").map((s) => (
                    <Button
                      key={s}
                      size="sm"
                      variant={data.status === s ? (s === "BOOKED" ? "booked" : "default") : "outline"}
                      onClick={() => patch.mutate({ status: s })}
                    >
                      {s}
                    </Button>
                  ))}
                </div>
              </Field>
              <Field label="Dates">
                <div className="grid grid-cols-2 gap-2">
                  <DateField
                    value={data.arrivalDate?.slice(0, 10) || ""}
                    onCommit={(v) => patch.mutate({ arrivalDate: v })}
                  />
                  <DateField
                    value={data.departureDate?.slice(0, 10) || ""}
                    onCommit={(v) => patch.mutate({ departureDate: v })}
                  />
                </div>
              </Field>
              <Field label="Notes">
                <Textarea
                  defaultValue={data.description || ""}
                  onBlur={(e) => {
                    if (e.target.value !== (data.description || ""))
                      patch.mutate({ description: e.target.value || null });
                  }}
                />
              </Field>
              {data.weatherSummary && (
                <Field label="Weather">
                  <p className="text-sm text-text-muted">{data.weatherSummary}</p>
                </Field>
              )}
              {data.visaNote || data.foodCostNote ? (
                <>
                  {data.visaNote && (
                    <Field label="Visa">
                      <p className="whitespace-pre-wrap text-xs text-text-muted">{data.visaNote}</p>
                    </Field>
                  )}
                  {data.foodCostNote && (
                    <Field label="Money">
                      <p className="whitespace-pre-wrap text-xs text-text-muted">{data.foodCostNote}</p>
                    </Field>
                  )}
                </>
              ) : (
                <Field label="Visa · Money">
                  <p className="text-xs text-text-dim">
                    Nothing saved yet. Ask Compass about visas or a daily budget for {data.name}.
                  </p>
                </Field>
              )}
              <Stays data={data} />
              <Separator />
              <Button variant="danger" size="sm" onClick={() => setConfirmingDrop(true)}>
                <Trash2 className="h-3 w-3" /> Drop leg
              </Button>
              <ConfirmDialog
                open={confirmingDrop}
                onOpenChange={setConfirmingDrop}
                title="Drop this leg?"
                description="It stays in history as DROPPED — nothing is lost, and you can revive it later."
                confirmLabel="Drop leg"
                onConfirm={() => drop.mutate()}
              />
            </TabsContent>

            <TabsContent value="subs" className="space-y-2">
              {data.children.length === 0 ? (
                <EmptyState
                  eyebrow="No cities yet"
                  body="Add cities to break this leg into specifics."
                />
              ) : (
                data.children.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => select(c.id)}
                    className="block w-full rounded-md border border-line bg-bg-raised/50 px-3 py-2 text-left transition-colors duration-fast hover:bg-bg-hover"
                  >
                    <div className="text-sm text-text">{c.name}</div>
                    <div className="text-xs text-text-dim">{formatDateRange(c.arrivalDate, c.departureDate)}</div>
                  </button>
                ))
              )}
            </TabsContent>

            <TabsContent value="tasks" className="space-y-2">
              {data.tasks.length === 0 ? (
                <EmptyState eyebrow="No tasks linked" body="Tasks tied to this location will show up here." />
              ) : (
                data.tasks.map((t) => (
                  <div key={t.id} className="flex items-center gap-2 rounded-md border border-line bg-bg-raised/50 px-3 py-2">
                    <span className="text-sm">{CATEGORY_ICON[t.category as keyof typeof CATEGORY_ICON] ?? "•"}</span>
                    <div className="flex-1">
                      <div className="text-sm text-text">{t.title}</div>
                      <div className="mt-0.5 flex gap-1">
                        <Badge tone={t.priority === "P0" ? "red" : t.priority === "P1" ? "amber" : "muted"}>{t.priority}</Badge>
                        <Badge tone={t.status === "DONE" ? "green" : "muted"}>{t.status}</Badge>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </TabsContent>
          </div>
        </Tabs>
      )}
    </motion.aside>
  );
}

/** Commit-on-blur (or Enter) date input — no PATCH per keystroke. */
function DateField({ value, onCommit }: { value: string; onCommit: (v: string | null) => void }) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => setV(value), [value]);
  return (
    <Input
      type="date"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v !== value) onCommit(v || null); }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
    />
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-label text-text-dim">{label}</div>
      {children}
    </div>
  );
}

function Stays({ data }: { data: LocationDetail }) {
  const hostels = safeJSON<Stay[]>(data.hostelLinks, []);
  const work = safeJSON<Stay[]>(data.workawayLinks, []);
  if (hostels.length === 0 && work.length === 0) return null;
  return (
    <Field label="Stays">
      <StayList stays={hostels} kind="hostel" />
      <StayList stays={work} kind="work-exchange" />
    </Field>
  );
}

function StayList({ stays, kind }: { stays: Stay[]; kind: string }) {
  if (stays.length === 0) return null;
  return (
    <div>
      <div className="mb-1 font-mono text-[10px] uppercase tracking-[.08em] text-text-dim">{kind}</div>
      <div className="space-y-1">
        {stays.map((s, i) => (
          <a key={i} href={s.url} target="_blank" rel="noreferrer" className="block rounded-md border border-line bg-bg-raised/50 px-3 py-2 hover:bg-line">
            <div className="flex items-baseline justify-between">
              <div className="text-sm text-text">{s.name}</div>
              <div className="text-xs text-accent-cyan">{formatUsd(s.priceUsd)}</div>
            </div>
            <div className="text-[11px] text-text-dim">{s.source}</div>
          </a>
        ))}
      </div>
    </div>
  );
}
