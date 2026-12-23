"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Sparkles, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  tripId: string;
  tripName: string;
}

// Saves notes to the trip and kicks off Compass deep-research from any
// existing trip — not just newly-created ones. Used both as a re-run if
// the owner updates his plans and as the initial trigger when he didn't add
// notes at create time.
export function DeepStartDialog({ open, onOpenChange, tripId, tripName }: Props) {
  const qc = useQueryClient();
  const router = useRouter();
  const [notes, setNotes] = React.useState("");
  const [loaded, setLoaded] = React.useState(false);

  // Pull current seedNotes when dialog opens.
  const { data: trip } = useQuery<{ id: string; seedNotes: string | null }>({
    queryKey: ["trip", tripId, "seedNotes"],
    queryFn: () => fetch(`/api/trips/${tripId}`).then((r) => (r.ok ? r.json() : { seedNotes: null })),
    enabled: open,
    staleTime: 0,
  });

  React.useEffect(() => {
    if (open) {
      setLoaded(false);
      setNotes("");
    }
  }, [open, tripId]);

  React.useEffect(() => {
    if (open && trip && !loaded) {
      setNotes(trip.seedNotes ?? "");
      setLoaded(true);
    }
  }, [open, trip, loaded]);

  const run = useMutation({
    mutationFn: async () => {
      // Persist notes first so deep-start reads the current text.
      const patch = await fetch(`/api/trips/${tripId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seedNotes: notes }),
      });
      if (!patch.ok) throw new Error((await patch.text()).slice(0, 200));

      const start = await fetch(`/api/trips/${tripId}/deep-start`, { method: "POST" });
      if (!start.ok) throw new Error((await start.text()).slice(0, 200));
      return start.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sessions"] });
      onOpenChange(false);
      toast.success("Compass is researching — opening chat");
      router.push("/chat");
    },
    onError: (e: Error) => toast.error(`Deep research failed: ${e.message}`),
  });

  const hasNotes = notes.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-accent-cyan" />
          Compass deep research — {tripName}
        </DialogTitle>
        <DialogDescription className="mt-1">
          Paste a plan doc, bullet points, anything. Compass reads it, researches what it doesn't know, and starts filling in the map, edges, tasks, and budget. It'll ask questions inline only if it's genuinely stuck.
        </DialogDescription>

        <div className="mt-4">
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={`Drop in your plans.

Examples:
• cities you want to hit
• who's coming
• hard dates / can't-miss events
• budget vibe
• what kind of trip (chill / chaos / mountains / cities)`}
            className="min-h-[220px] text-xs leading-relaxed"
            maxLength={50_000}
          />
          {hasNotes && (
            <p className="text-micro mt-1 text-text-muted">
              {notes.length} chars
              {trip?.seedNotes && trip.seedNotes !== notes && " · edited from last run"}
            </p>
          )}
        </div>

        <p className="text-micro mt-3 rounded-md border border-accent-amber/30 bg-accent-amber/5 p-2 text-accent-amber/90">
          Running this spends real tokens on Opus 4.7 + Scout + Sky. Fine for new trips and major re-plans — don't spam it.
        </p>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={run.isPending}>
            Cancel
          </Button>
          <Button onClick={() => run.mutate()} disabled={run.isPending || !hasNotes}>
            {run.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
            {run.isPending ? "Kicking off…" : "Save & deep-research"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
