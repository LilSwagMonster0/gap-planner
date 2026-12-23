import * as React from "react";
import { cn } from "@/lib/utils";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        "min-h-[80px] w-full rounded-md border border-line bg-bg-raised/60 px-3 py-2 font-sans text-sm text-text placeholder:text-text-dim focus:border-accent-cyan/50 focus:outline-none focus:ring-1 focus:ring-accent-cyan/30 resize-none",
        className
      )}
      {...props}
    />
  )
);
Textarea.displayName = "Textarea";
