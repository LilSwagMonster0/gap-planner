"use client";
import * as React from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pencil, Trash2, Check, X, Users, ChevronDown, Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MembersPanel } from "./MembersPanel";
import { DeepStartDialog } from "./DeepStartDialog";
import { cn } from "@/lib/utils";

interface TripRow {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  stopCount: number;
  taskCount: number;
}

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  trips: TripRow[];
  activeTripId: string;
  onChanged: () => void;
}

export function ManageTripsDialog({ open, onOpenChange, trips, activeTripId, onChanged }: Props) {
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editName, setEditName] = React.useState("");
  const [editStart, setEditStart] = React.useState("");
  const [editEnd, setEditEnd] = React.useState("");
  const [membersOpenId, setMembersOpenId] = React.useState<string | null>(null);
  const [deepStartTrip, setDeepStartTrip] = React.useState<TripRow | null>(null);
  const [pendingDelete, setPendingDelete] = React.useState<TripRow | null>(null);

  const beginEdit = (t: TripRow) => {
    setEditingId(t.id);
    setEditName(t.name);
    setEditStart(t.startDate.slice(0, 10));
    setEditEnd(t.endDate.slice(0, 10));
  };
  const cancelEdit = () => setEditingId(null);

  const save = useMutation({
    mutationFn: async (id: string) => {
      const r = await fetch(`/api/trips/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName, startDate: editStart, endDate: editEnd }),
      });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: () => {
      setEditingId(null);
      onChanged();
      toast.success("Trip updated");
    },
    onError: (e: Error) => toast.error(`Update failed: ${e.message}`),
  });

  const del = useMutation({
    mutationFn: async (id: string) => {
      const r = await fetch(`/api/trips/${id}`, { method: "DELETE" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "delete failed");
      return r.json();
    },
    onSuccess: () => {
      onChanged();
      toast.success("Trip deleted");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const confirmDelete = (t: TripRow) => setPendingDelete(t);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogTitle>Manage trips</DialogTitle>
        <DialogDescription className="mt-1">
          Rename, adjust dates, or delete. Deleting a trip removes all its stops, edges, and tasks.
        </DialogDescription>

        <ul className="mt-5 space-y-2 max-h-[60vh] overflow-y-auto pr-1">
          {trips.map((t) => {
            const isActive = t.id === activeTripId;
            const isEditing = editingId === t.id;
            return (
              <li
                key={t.id}
                className="rounded-md border border-line bg-bg-base/40 p-3"
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <Input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={120}
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Input type="date" value={editStart} onChange={(e) => setEditStart(e.target.value)} />
                      <Input type="date" value={editEnd} onChange={(e) => setEditEnd(e.target.value)} />
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <Button size="sm" variant="ghost" onClick={cancelEdit} disabled={save.isPending}>
                        <X className="h-3 w-3" /> Cancel
                      </Button>
                      <Button size="sm" onClick={() => save.mutate(t.id)} disabled={save.isPending}>
                        <Check className="h-3 w-3" /> {save.isPending ? "Saving…" : "Save"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm text-text">{t.name}</span>
                        {isActive && (
                          <span className="text-label rounded-sm bg-accent-cyan/10 px-1.5 py-0.5 text-accent-cyan">
                            active
                          </span>
                        )}
                      </div>
                      <div className="text-micro mt-0.5 text-text-muted">
                        {t.startDate.slice(0, 10)} → {t.endDate.slice(0, 10)} · {t.stopCount} stops · {t.taskCount} tasks
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeepStartTrip(t)}
                        title="Open Compass deep research for this trip"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-accent-cyan" /> Research
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setMembersOpenId(membersOpenId === t.id ? null : t.id)}
                        title="Invite people to this trip"
                      >
                        <Users className="h-3.5 w-3.5" /> Share
                        <ChevronDown className={cn("h-3 w-3 transition-transform", membersOpenId === t.id && "rotate-180")} />
                      </Button>
                      <Button size="icon" variant="ghost" onClick={() => beginEdit(t)} title="Rename / edit dates">
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => confirmDelete(t)}
                        disabled={trips.length <= 1 || del.isPending}
                        title={trips.length <= 1 ? "Can't delete your only trip" : "Delete trip"}
                        className="hover:text-accent-red"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
                {membersOpenId === t.id && !isEditing && (
                  <div className="mt-3 border-t border-line/60 pt-3">
                    <MembersPanel tripId={t.id} tripName={t.name} />
                  </div>
                )}
              </li>
            );
          })}
          {trips.length === 0 && (
            <li className="rounded-md border border-line bg-bg-base/40 p-4 text-center text-xs text-text-dim">
              No trips yet.
            </li>
          )}
        </ul>

        <div className="mt-5 flex justify-end">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </DialogContent>
      {deepStartTrip && (
        <DeepStartDialog
          open={!!deepStartTrip}
          onOpenChange={(o) => !o && setDeepStartTrip(null)}
          tripId={deepStartTrip.id}
          tripName={deepStartTrip.name}
        />
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => { if (!o) setPendingDelete(null); }}
        title="Delete trip?"
        description={pendingDelete
          ? `"${pendingDelete.name}" — this also removes its ${pendingDelete.stopCount} stops and ${pendingDelete.taskCount} tasks. This can't be undone.`
          : undefined}
        confirmLabel="Delete trip"
        onConfirm={() => { if (pendingDelete) del.mutate(pendingDelete.id); }}
      />
    </Dialog>
  );
}
