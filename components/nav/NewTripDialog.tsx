"use client";
import * as React from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: () => void;
}

export function NewTripDialog({ open, onOpenChange, onCreated }: Props) {
  const router = useRouter();
  const [name, setName] = React.useState("");
  const [startDate, setStartDate] = React.useState("");
  const [endDate, setEndDate] = React.useState("");
  const [budget, setBudget] = React.useState("");
  const [seedNotes, setSeedNotes] = React.useState("");

  // Reset form whenever the dialog re-opens so stale text doesn't leak across
  // create attempts.
  React.useEffect(() => {
    if (open) {
      setName("");
      setStartDate("");
      setEndDate("");
      setBudget("");
      setSeedNotes("");
    }
  }, [open]);

  const create = useMutation({
    mutationFn: async () => {
      const budgetUsd = budget.trim() ? Number(budget) : null;
      if (budgetUsd != null && Number.isNaN(budgetUsd)) throw new Error("budget must be a number");
      const r = await fetch("/api/trips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim() || "New Trip",
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          budgetUsd,
          seedNotes: seedNotes.trim() || undefined,
        }),
      });
      if (!r.ok) throw new Error(await r.text());
      const trip = await r.json();

      // Deep-start kickoff. We don't await the agent finish — we just fire
      // the POST and let it run in the background. The chat panel will pick
      // up the in-flight session on the next render.
      let sessionId: string | null = null;
      if (seedNotes.trim()) {
        const dr = await fetch(`/api/trips/${trip.id}/deep-start`, { method: "POST" });
        if (dr.ok) {
          const j = await dr.json();
          sessionId = j.sessionId;
        } else {
          // Trip was still created — surface the failure but don't roll back.
          const err = await dr.text().catch(() => "");
          toast.warning(`Trip created, but deep-start failed: ${err.slice(0, 160)}`);
        }
      }

      return { trip, sessionId };
    },
    onSuccess: ({ trip, sessionId }) => {
      onCreated();
      onOpenChange(false);
      if (sessionId) {
        toast.success(`Created "${trip.name}" — Compass is planning now`);
        router.push("/chat");
      } else {
        toast.success(`Created "${trip.name}" — now active`);
      }
    },
    onError: (e: Error) => toast.error(`Create failed: ${e.message}`),
  });

  const datesValid = !startDate || !endDate || new Date(endDate) >= new Date(startDate);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>New trip</DialogTitle>
        <DialogDescription className="mt-1">
          A fresh plan. Drop in notes and Compass will start filling in the map, tasks, and budget for you.
        </DialogDescription>

        <form
          className="mt-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!datesValid) {
              toast.error("End date must be on or after start date");
              return;
            }
            create.mutate();
          }}
        >
          <div>
            <label className="text-label mb-1 block text-text-dim">
              name
            </label>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Summer w/ the guys"
              maxLength={120}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-label mb-1 block text-text-dim">
                start
              </label>
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div>
              <label className="text-label mb-1 block text-text-dim">
                end
              </label>
              <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </div>
          </div>
          {!datesValid && (
            <p className="text-micro text-accent-red">
              end date is before start date
            </p>
          )}

          <div>
            <label className="text-label mb-1 block text-text-dim">
              budget (USD, optional)
            </label>
            <Input
              type="number"
              min="0"
              step="100"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="2500"
            />
          </div>

          <div>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <label className="text-label block text-text-dim">
                plans / notes (optional)
              </label>
              <span className="text-micro text-accent-cyan/80">
                <Sparkles className="mr-0.5 inline h-2.5 w-2.5" />
                triggers compass deep-start
              </span>
            </div>
            <Textarea
              value={seedNotes}
              onChange={(e) => setSeedNotes(e.target.value)}
              placeholder={`Paste anything — a doc, bullet points, group chat ramble.

Examples:
• cities you want to hit
• who's coming
• hard dates / can't-miss events
• budget vibe
• what kind of trip (chill / chaos / mountains / cities)

Compass will read it, do the research, and start filling in the map, tasks, edges, and budget. It'll ask questions if it gets stuck.`}
              className="min-h-[160px] text-xs leading-relaxed"
              maxLength={50_000}
            />
            {seedNotes.trim().length > 0 && (
              <p className="text-micro mt-1 text-text-muted">
                {seedNotes.length} chars · After create, you'll land on the chat tab to watch Compass work.
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={create.isPending}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || !datesValid}>
              {create.isPending
                ? seedNotes.trim() ? "Creating + kicking off Compass…" : "Creating…"
                : seedNotes.trim() ? "Create & deep-start" : "Create trip"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
