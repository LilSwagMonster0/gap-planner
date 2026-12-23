import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * Surface discipline — pick one, don't invent alpha stops:
 *  - panel  (default): solid in-flow content card
 *  - raised: quieter in-flow card (rows, nested sections)
 *  - glass:  floating over the map (rails, HUD clusters)
 *  - float:  dialogs/popovers/dropdowns level
 */
const cardVariants = cva("border border-line", {
  variants: {
    surface: {
      panel: "rounded-lg bg-bg-panel shadow-1",
      raised: "rounded-md bg-bg-raised",
      glass: "rounded-lg bg-bg-raised/85 shadow-2 backdrop-blur-md",
      float: "rounded-lg border-line-strong bg-bg-panel shadow-3",
    },
  },
  defaultVariants: { surface: "panel" },
});

export interface CardProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof cardVariants> {}

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, surface, ...props }, ref) => (
    <div ref={ref} className={cn(cardVariants({ surface }), className)} {...props} />
  )
);
Card.displayName = "Card";

export const CardHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("border-b border-line px-4 py-3", className)} {...props} />
);

export const CardTitle = ({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h3
    className={cn("font-mono text-[10px] uppercase tracking-[.14em] text-text-muted", className)}
    {...props}
  />
);

export const CardContent = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("px-4 py-3", className)} {...props} />
);
