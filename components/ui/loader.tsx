import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface RadarLoaderProps {
  /** lg = full-surface loads (128px rings), sm = inline/pane loads (64px). */
  size?: "sm" | "lg";
  /** Mono uppercase caption under the rings, e.g. "Loading plan…". */
  label?: string;
  /** Absolutely fills the nearest positioned ancestor and dims it. */
  overlay?: boolean;
  className?: string;
}

/**
 * The app's signature concentric-radar loader (extracted from the map tab).
 * Use this for EVERY loading state — no more bare "Loading…" text.
 *
 *   {isLoading ? <RadarLoader overlay label="Loading plan…" /> : …}
 *   {isFetching && <RadarLoader size="sm" />}
 */
export function RadarLoader({ size = "lg", label, overlay = false, className }: RadarLoaderProps) {
  const lg = size === "lg";
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3",
        overlay && "absolute inset-0 z-20 bg-bg-base/95",
        className
      )}
      role="status"
      aria-live="polite"
      aria-label={label ?? "Loading"}
    >
      <div className={cn("relative", lg ? "h-32 w-32" : "h-16 w-16")}>
        <div className="absolute inset-0 animate-pulseSoft rounded-full border border-line-strong/40" />
        <div
          className={cn(
            "absolute animate-pulseSoft rounded-full border border-line-strong/30 [animation-delay:250ms]",
            lg ? "inset-3" : "inset-2"
          )}
        />
        <div
          className={cn(
            "absolute animate-pulseSoft rounded-full border border-line-strong/20 [animation-delay:500ms]",
            lg ? "inset-7" : "inset-4"
          )}
        />
        <Loader2
          className={cn(
            "absolute inset-0 m-auto animate-spin text-accent-cyan",
            lg ? "h-6 w-6" : "h-4 w-4"
          )}
        />
      </div>
      {label && (
        <div className="font-mono text-[11px] uppercase tracking-[.18em] text-text-muted">
          {label}
        </div>
      )}
    </div>
  );
}
