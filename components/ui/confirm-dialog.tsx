"use client";
import * as React from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Mono micro-caps heading, e.g. "Delete session?". */
  title: string;
  /** Optional muted body copy explaining consequences. */
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive styling on the confirm button (default true — most confirms delete). */
  danger?: boolean;
  /** Runs after the dialog closes on confirm. */
  onConfirm: () => void;
}

/**
 * The house replacement for window.confirm — an in-app dark-HUD dialog
 * instead of an OS-native popup. Controlled: the call site owns `open`
 * (typically a "pending target" state for list rows).
 *
 *   const [pending, setPending] = React.useState<string | null>(null);
 *   <Button onClick={() => setPending(id)}>Delete</Button>
 *   <ConfirmDialog
 *     open={pending !== null}
 *     onOpenChange={(o) => !o && setPending(null)}
 *     title="Delete session?"
 *     onConfirm={() => remove.mutate(pending!)}
 *   />
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = true,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogTitle>{title}</DialogTitle>
        {description ? (
          <DialogDescription className="mt-3">{description}</DialogDescription>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? "danger" : "default"}
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
