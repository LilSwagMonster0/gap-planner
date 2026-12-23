"use client";
import * as React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Layers } from "lucide-react";
import { MAP_STYLE_LABEL, type MapStyleKey } from "@/lib/map-styles";
import { popIn } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const KEYS: MapStyleKey[] = ["default", "dark", "satellite", "topo"];

export function MapStyleSwitcher({
  value, onChange,
}: {
  value: MapStyleKey;
  onChange: (k: MapStyleKey) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <Button variant="overlay" onClick={() => setOpen((o) => !o)} title="Map style">
        <Layers className="h-3 w-3" /> {MAP_STYLE_LABEL[value]}
      </Button>
      <AnimatePresence>
        {open && (
          <motion.div
            variants={popIn}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="surface-float absolute right-0 z-30 mt-1 w-32 p-1"
          >
            {KEYS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => { onChange(k); setOpen(false); }}
                className={cn(
                  "block w-full rounded-md px-2 py-1.5 text-left text-label transition-colors duration-fast",
                  k === value ? "bg-line-strong text-accent-cyan" : "text-text-muted hover:bg-line hover:text-text",
                )}
              >
                {MAP_STYLE_LABEL[k]}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
