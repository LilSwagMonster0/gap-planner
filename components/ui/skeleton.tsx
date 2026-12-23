import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Loading placeholder block. Compose per-page skeletons from these
 * instead of bespoke "crunching numbers…" text. Size with className:
 *
 *   <Skeleton className="h-4 w-40" />
 *   <Skeleton className="h-24 rounded-lg" />
 */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("animate-pulse rounded-md bg-line-strong", className)} {...props} />;
}
