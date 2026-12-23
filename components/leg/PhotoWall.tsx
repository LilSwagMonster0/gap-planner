"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { X, ExternalLink } from "lucide-react";
import { overlayFade } from "@/lib/motion";
import { RadarLoader } from "@/components/ui/loader";
import { cn } from "@/lib/utils";

interface WallPhoto {
  name: string;
  locationId: string;
  locationName: string;
  isCountry: boolean;
  lat: number;
  lng: number;
  url: string;
  thumbUrl: string;
  summary: string | null;
  pageUrl: string;
}

export function PhotoWall({
  legId, open, onClose, onPhotoClick,
}: {
  legId: string;
  open: boolean;
  onClose: () => void;
  onPhotoClick: (p: WallPhoto) => void;
}) {
  const { data, isLoading } = useQuery<{ photos: WallPhoto[] }>({
    queryKey: ["leg-photos", legId],
    queryFn: async () => {
      const r = await fetch(`/api/leg-photos/${legId}`);
      if (!r.ok) return { photos: [] };
      return r.json();
    },
    enabled: open,
    staleTime: 60 * 60 * 1000,
  });

  // ESC closes
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Group by location
  const grouped = React.useMemo(() => {
    if (!data?.photos) return [];
    const map = new Map<string, { name: string; isCountry: boolean; photos: WallPhoto[] }>();
    for (const p of data.photos) {
      const key = p.locationId;
      const e = map.get(key) ?? { name: p.locationName, isCountry: p.isCountry, photos: [] };
      e.photos.push(p);
      map.set(key, e);
    }
    return [...map.values()];
  }, [data]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          variants={overlayFade}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="absolute inset-0 z-40 bg-bg-base/95 backdrop-blur-md"
        >
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between border-b border-line px-4 py-3 md:px-6">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">photo wall</p>
                <p className="text-sm text-text">{data?.photos?.length ?? 0} photos · click any to fly there</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-line bg-bg-raised/85 p-1.5 text-text-muted hover:text-text"
                title="Close (esc)"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6">
              {isLoading && (
                <RadarLoader
                  size="sm"
                  label="Loading photos from Wikipedia… (first load can take 5-10s)"
                  className="py-12"
                />
              )}
              {grouped.map((g) => (
                <div key={g.name} className="mb-6">
                  <div className="mb-2 flex items-baseline gap-2">
                    <p className={cn(
                      "font-mono text-[11px] uppercase tracking-[.14em]",
                      g.isCountry ? "text-accent-cyan" : "text-text-muted",
                    )}>
                      {g.isCountry ? "country · " : "city · "}{g.name}
                    </p>
                    <p className="font-mono text-[10px] text-text-dim">{g.photos.length} photos</p>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                    {g.photos.map((p) => (
                      <button
                        key={p.url}
                        type="button"
                        onClick={() => onPhotoClick(p)}
                        title={p.name}
                        className="group relative aspect-square overflow-hidden rounded-md border border-line/70 bg-bg-raised/40 hover:border-accent-cyan"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={p.thumbUrl}
                          alt={p.name}
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                          loading="lazy"
                        />
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-bg-raised/95 to-transparent px-1.5 py-1.5">
                          <p className="truncate text-[11px] font-medium text-text">{p.name}</p>
                          {p.summary && (
                            <p className="truncate font-mono text-[10px] text-text-dim">{p.summary.slice(0, 64)}</p>
                          )}
                        </div>
                        <a
                          href={p.pageUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="absolute right-1 top-1 rounded-md border border-line bg-bg-raised/80 p-1 text-text-muted opacity-0 transition-opacity hover:text-text group-hover:opacity-100"
                          title="Open Wikipedia"
                        >
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
