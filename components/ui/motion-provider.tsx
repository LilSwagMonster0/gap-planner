"use client";
import type { ReactNode } from "react";
import { MotionConfig } from "framer-motion";

/**
 * Makes every framer-motion component in the tree respect the OS
 * prefers-reduced-motion setting. Mounted once in app/layout.tsx.
 * CSS animations are covered by the media query in globals.css;
 * maplibre camera flights by cameraDuration() in lib/motion.ts.
 */
export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
