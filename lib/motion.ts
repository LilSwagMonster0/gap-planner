// Shared motion system — the ONLY allowed framer-motion configs.
// CSS twins live in app/globals.css (--ease-out, --t-fast/med/slow).
// Do not inline ad-hoc springs/durations in components; import from here.
//
// No "use client" directive on purpose: constants are universal, the hook
// is only legal inside client components (which is where animation lives).
import * as React from "react";
import type { Transition, Variants } from "framer-motion";

/* ── Tokens ───────────────────────────────────────────────────────── */

/** Durations in seconds. Mirrors --t-fast/--t-med/--t-slow (120/220/420ms). */
export const DUR = { fast: 0.12, med: 0.22, slow: 0.42 } as const;

/** House decel curve. Mirrors --ease-out: cubic-bezier(.22,1,.36,1). */
export const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];

/** Symmetric curve for exits/moves. Mirrors --ease-in-out. */
export const EASE_IN_OUT: [number, number, number, number] = [0.65, 0, 0.35, 1];

/* ── Springs (pick one, never invent stiffness/damping pairs) ─────── */

/** Panels, cards, layout pills (layoutId), pin scale changes. */
export const SPRING_UI: Transition = { type: "spring", stiffness: 300, damping: 32 };

/** Snappy pops: badges, small toggles, hover emphasis. */
export const SPRING_POP: Transition = { type: "spring", stiffness: 380, damping: 28 };

/** Progress bars, big animated numbers, slow settles. */
export const SPRING_SOFT: Transition = { type: "spring", stiffness: 120, damping: 20 };

/* ── Tweens ───────────────────────────────────────────────────────── */

export const TWEEN_FAST: Transition = { duration: DUR.fast, ease: EASE_OUT };
export const TWEEN_MED: Transition = { duration: DUR.med, ease: EASE_OUT };
export const TWEEN_SLOW: Transition = { duration: DUR.slow, ease: EASE_OUT };

/* ── Variants — use with initial="hidden" animate="visible" exit="exit" ── */

/** Content entering in flow: rows, cards, sections. */
export const fadeSlideUp: Variants = {
  hidden: { opacity: 0, y: 8 },
  visible: { opacity: 1, y: 0, transition: TWEEN_MED },
  exit: { opacity: 0, y: 8, transition: TWEEN_FAST },
};

/** Simple fade for overlays/backdrops. */
export const overlayFade: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: TWEEN_FAST },
  exit: { opacity: 0, transition: TWEEN_FAST },
};

/** Popovers, dropdowns, command palette. */
export const popIn: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: 4 },
  visible: { opacity: 1, scale: 1, y: 0, transition: TWEEN_FAST },
  exit: { opacity: 0, scale: 0.97, y: 4, transition: { duration: 0.1, ease: EASE_OUT } },
};

/**
 * Right-hand side panels (LocationPanel, EdgePanel).
 * The parent must own <AnimatePresence> around the conditional render,
 * with a stable `key` per entity, or exit never plays.
 */
export const panelSlide: Variants = {
  hidden: { x: "110%" },
  visible: { x: 0, transition: SPRING_UI },
  exit: { x: "110%", transition: { duration: DUR.med, ease: EASE_IN_OUT } },
};

/** Put on a parent with variants to stagger `fadeSlideUp` children. */
export const staggerChildren: Variants = {
  visible: { transition: { staggerChildren: 0.035 } },
};

/* ── Reduced motion ───────────────────────────────────────────────── */

/**
 * Non-hook check for imperative code paths (maplibre camera, RAF loops).
 * Safe on the server (returns false).
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Pass maplibre camera durations through this:
 *   map.fitBounds(b, { duration: cameraDuration(900) })
 * Returns 0 when the user prefers reduced motion.
 */
export function cameraDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}

/**
 * Reactive version for render-time decisions (e.g. disabling pulse rings,
 * skipping auto-tours). SSR-stable: false on first render, updates on mount.
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}
