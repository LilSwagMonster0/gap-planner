import * as React from "react";
import { cn } from "@/lib/utils";
import { cva, type VariantProps } from "class-variance-authority";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] tracking-[.10em] uppercase",
  {
    variants: {
      tone: {
        cyan:   "bg-accent-cyan/10 text-accent-cyan border border-accent-cyan/30",
        green:  "bg-accent-green/10 text-accent-green border border-accent-green/30",
        amber:  "bg-accent-amber/10 text-accent-amber border border-accent-amber/30",
        violet: "bg-accent-violet/10 text-accent-violet border border-accent-violet/30",
        red:    "bg-accent-red/10 text-accent-red border border-accent-red/30",
        muted:  "bg-line text-text-muted border border-line",
      },
    },
    defaultVariants: { tone: "muted" },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
