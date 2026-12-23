"use client";
import * as React from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Plus, Check, Settings2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { broadcastInvalidate } from "@/components/providers/QueryProvider";
import { NewTripDialog } from "./NewTripDialog";
import { ManageTripsDialog } from "./ManageTripsDialog";

interface TripRow {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  budgetUsd: number | null;
  stopCount: number;
  taskCount: number;
}
interface TripsResponse {
  activeTripId: string;
  trips: TripRow[];
}

function fmtRange(start: string, end: string): string {
  const s = new Date(start);
  const e = new Date(end);
  const sY = s.getUTCFullYear();
  const eY = e.getUTCFullYear();
  const sM = s.toLocaleString("en", { month: "short", timeZone: "UTC" });
  const eM = e.toLocaleString("en", { month: "short", timeZone: "UTC" });
  if (sY === eY) {
    return sM === eM ? `${sM} ${sY}` : `${sM}–${eM} ${sY}`;
  }
  return `${sM} ${sY} → ${eM} ${eY}`;
}

interface WhoAmI {
  mode: "owner" | "member";
  tripId: string;
  tripName: string;
  memberEmail: string | null;
}

export function TripSelector() {
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [newOpen, setNewOpen] = React.useState(false);
  const [manageOpen, setManageOpen] = React.useState(false);

  const { data: who } = useQuery<WhoAmI>({
    queryKey: ["whoami"],
    queryFn: () => fetch("/api/whoami").then((r) => r.json()),
    staleTime: 30_000,
  });
  const isMember = who?.mode === "member";

  // In member mode the /api/trips endpoint returns just the member's trip.
  // (See /api/trips/route.ts — when the cookie is set, listTrips is still
  // global, but we filter client-side below to be safe.) The Popover is
  // collapsed to a read-only badge for members.
  const { data, isLoading } = useQuery<TripsResponse>({
    queryKey: ["trips"],
    queryFn: () => fetch("/api/trips").then((r) => r.json()),
    staleTime: 10_000,
    enabled: !isMember,
  });

  // Invalidate everything that's scoped to the active trip. Keep the list in
  // one place so adding a new query elsewhere doesn't go stale on trip switch.
  const invalidateAllTripData = React.useCallback(() => {
    const keys = [
      ["trip"], ["trips"], ["tasks"], ["locations"], ["edges"],
      ["insights"], ["picks"], ["budget", "predict", ""], ["budget"],
    ];
    for (const k of keys) qc.invalidateQueries({ queryKey: k });
    broadcastInvalidate(keys);
  }, [qc]);

  const switchTo = useMutation({
    mutationFn: async (id: string) => {
      const r = await fetch("/api/trips/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: (trip: { name: string }) => {
      setOpen(false);
      invalidateAllTripData();
      toast.success(`Switched to ${trip.name}`);
    },
    onError: (e: Error) => toast.error(`Switch failed: ${e.message}`),
  });

  const active = data?.trips.find((t) => t.id === data?.activeTripId);
  const label = isMember
    ? who?.tripName ?? "trip"
    : active?.name ?? (isLoading ? "loading…" : "no trip");

  // Members see a read-only chip: their trip name + a small badge. No
  // switcher (they only have one trip), no "new trip" button (they're not
  // the owner), no "manage" (they can't see other members or revoke).
  if (isMember) {
    return (
      <div
        className="flex min-w-0 items-center gap-1.5 rounded-md border border-accent-cyan/30 bg-accent-cyan/5 px-2 py-1 font-mono text-[11px] tracking-[.12em] text-accent-cyan"
        title={who?.memberEmail ? `Signed in as ${who.memberEmail}` : ""}
      >
        <span className="max-w-[200px] truncate">{label}</span>
        <span className="rounded-sm bg-accent-cyan/15 px-1 py-0.5 text-[10px] uppercase tracking-[.14em]">
          guest
        </span>
      </div>
    );
  }

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className="flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-bg-raised/85 px-2 py-1 font-mono text-[11px] tracking-[.14em] text-text transition-colors duration-fast ease-out hover:border-line-strong hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cyan/40"
            aria-label="Switch trip"
            title="Switch trip"
          >
            <span className="max-w-[140px] truncate">{label}</span>
            <ChevronDown className={cn("h-3 w-3 text-text-muted transition-transform", open && "rotate-180")} />
          </button>
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Content
            align="start"
            sideOffset={6}
            className="surface-float z-50 w-72 origin-[var(--radix-popover-content-transform-origin)] p-1.5 data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out"
          >
            <div className="text-label mb-1 px-2 py-1.5 text-text-dim">
              your trips
            </div>
            <ul className="max-h-72 overflow-y-auto">
              {(data?.trips ?? []).map((t) => {
                const isActive = t.id === data?.activeTripId;
                const isSwitching = switchTo.isPending && switchTo.variables === t.id;
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      disabled={switchTo.isPending}
                      onClick={() => !isActive && switchTo.mutate(t.id)}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-md px-2 py-2 text-left transition-colors",
                        isActive ? "bg-accent-cyan/10 text-accent-cyan" : "hover:bg-line",
                      )}
                    >
                      <span className="mt-0.5 w-3 shrink-0">
                        {isSwitching ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : isActive ? (
                          <Check className="h-3 w-3" />
                        ) : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-text">{t.name}</span>
                        <span className="text-micro mt-0.5 block text-text-muted">
                          {fmtRange(t.startDate, t.endDate)}
                          {(t.stopCount > 0 || t.taskCount > 0) && (
                            <>
                              {" · "}
                              {t.stopCount} stop{t.stopCount === 1 ? "" : "s"}
                              {" · "}
                              {t.taskCount} task{t.taskCount === 1 ? "" : "s"}
                            </>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {!isLoading && (data?.trips.length ?? 0) === 0 && (
                <li className="px-2 py-3 text-center text-xs text-text-dim">No trips yet.</li>
              )}
            </ul>

            {/* Switching only. Share + Compass deep research live inside
                Manage trips (per-row actions) — one home each, two deliberate
                clicks for the token-spending action instead of one accidental. */}
            <div className="my-1 h-px bg-line" />

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setNewOpen(true);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-text hover:bg-line"
            >
              <Plus className="h-3.5 w-3.5 text-accent-cyan" />
              New trip
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setManageOpen(true);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-text-muted hover:bg-line hover:text-text"
            >
              <Settings2 className="h-3.5 w-3.5" />
              Manage trips
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <NewTripDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        onCreated={() => {
          invalidateAllTripData();
        }}
      />
      <ManageTripsDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        trips={data?.trips ?? []}
        activeTripId={data?.activeTripId ?? ""}
        onChanged={() => {
          invalidateAllTripData();
        }}
      />
    </>
  );
}
