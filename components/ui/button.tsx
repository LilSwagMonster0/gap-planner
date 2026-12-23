"use client";
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-mono text-xs tracking-[.10em] transition-[color,background-color,border-color,box-shadow,transform,opacity] duration-fast ease-out active:scale-[.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cyan/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg-base disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "border border-accent-cyan/30 bg-accent-cyan/10 text-accent-cyan hover:bg-accent-cyan/20",
        outline: "border border-line bg-transparent text-text hover:bg-line",
        ghost: "bg-transparent text-text-muted hover:bg-line hover:text-text",
        danger:
          "border border-accent-red/30 bg-accent-red/10 text-accent-red hover:bg-accent-red/20",
        booked:
          "border border-accent-mint/30 bg-accent-mint/10 text-accent-mint hover:bg-accent-mint/20",
        /**
         * Floating over the map / calendar HUD — the recipe previously
         * hand-rolled in WorldMap, leg page and calendar headers.
         * Padding/type are fixed via compoundVariants; size is ignored.
         */
        overlay:
          "border border-line bg-bg-raised/85 text-text-muted backdrop-blur-sm hover:bg-bg-hover hover:text-text",
        /**
         * Rounded-full filter pills (tasks/budget). Drive the selected
         * state with data-active:  <Button variant="chip" data-active={on}>
         */
        chip: "rounded-full border border-line bg-transparent text-text-muted hover:border-line-strong hover:text-text data-[active=true]:border-accent-cyan/40 data-[active=true]:bg-accent-cyan/10 data-[active=true]:text-accent-cyan",
      },
      size: {
        default: "px-3 py-1.5 text-xs",
        sm: "px-2 py-1 text-[10px]",
        lg: "px-4 py-2 text-sm",
        icon: "h-8 w-8 p-0",
      },
    },
    compoundVariants: [
      { variant: "overlay", className: "px-2.5 py-1.5 text-[11px] uppercase tracking-[.14em]" },
      { variant: "chip", className: "rounded-full px-2.5 py-1 text-[10px] tracking-[.12em]" },
    ],
    defaultVariants: { variant: "default", size: "default" },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size }), className)} ref={ref} {...props} />;
  }
);
Button.displayName = "Button";

export { buttonVariants };
