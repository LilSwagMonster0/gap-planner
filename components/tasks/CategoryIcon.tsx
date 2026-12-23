// Category glyphs for tasks — lucide icons replace the emoji rainbow
// (🛂✈️🏨…) per VISUAL_SPEC §7.1. One source of truth so the tasks list,
// calendar cells and sidebar all draw the same glyph per category.
import * as React from "react";
import {
  Stamp, Plane, BedDouble, Briefcase, Syringe, Backpack,
  Banknote, FileText, CircleDashed, Compass,
} from "lucide-react";
import type { TaskCategory } from "@/lib/types";
import { cn } from "@/lib/utils";

export const CATEGORY_LUCIDE: Record<TaskCategory, React.ElementType> = {
  VISA:    Stamp,
  FLIGHT:  Plane,
  HOSTEL:  BedDouble,
  JOB:     Briefcase,
  VACCINE: Syringe,
  GEAR:    Backpack,
  MONEY:   Banknote,
  DOC:     FileText,
  MISC:    CircleDashed,
};

export function categoryIconFor(category: string): React.ElementType {
  return CATEGORY_LUCIDE[category as TaskCategory] ?? CircleDashed;
}

/**
 * The 24px rounded-square glyph tile that fronts every task row.
 * `compass` marks tasks Compass created for you — a calm violet corner dot
 * + icon tint, never a badge shout.
 */
export function CategoryTile({
  category, compass = false, className,
}: {
  category: string;
  compass?: boolean;
  className?: string;
}) {
  const Icon = categoryIconFor(category);
  return (
    <span
      className={cn(
        "relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border border-line bg-bg-raised",
        className,
      )}
      title={compass ? "Added by Compass" : undefined}
    >
      <Icon className={cn("h-3.5 w-3.5", compass ? "text-accent-violet/80" : "text-text-dim")} aria-hidden />
      {compass && (
        <span className="absolute -right-0.5 -top-0.5 flex h-2 w-2 items-center justify-center rounded-full bg-bg-base">
          <span className="h-1.5 w-1.5 rounded-full bg-accent-violet" aria-hidden />
        </span>
      )}
    </span>
  );
}

/** Inline micro marker for “Compass added this” used outside the tile. */
export function CompassMark({ className }: { className?: string }) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-accent-violet/80", className)}
      title="Added by Compass"
    >
      <Compass className="h-3 w-3" aria-hidden />
    </span>
  );
}
