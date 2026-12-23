import * as React from "react";
import { cn } from "@/lib/utils";

export interface EmptyStateProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Mono micro-caps line, e.g. "No tasks match" — the dashed-card signature. */
  eyebrow?: string;
  /** One or two sentences of muted body copy. */
  body?: React.ReactNode;
  /** Optional lucide icon (or any node) rendered above the eyebrow. */
  icon?: React.ReactNode;
  /** Optional CTA — pass a <Button>. */
  action?: React.ReactNode;
}

/**
 * The house style for absence (dashed hairline card, centered mono
 * eyebrow, muted body). Use for every empty list/tab/filter result.
 * `children` renders between body and action for custom extras
 * (e.g. the chat prompt suggestions).
 */
export function EmptyState({
  eyebrow,
  body,
  icon,
  action,
  className,
  children,
  ...props
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "rounded-lg border border-dashed border-line bg-bg-raised/40 p-6 text-center",
        className
      )}
      {...props}
    >
      {icon && <div className="mb-3 flex justify-center text-text-dim">{icon}</div>}
      {eyebrow && (
        <p className="font-mono text-[11px] uppercase tracking-[.18em] text-text-dim">{eyebrow}</p>
      )}
      {body && <p className="mt-2 text-[13px] leading-relaxed text-text-muted">{body}</p>}
      {children}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
