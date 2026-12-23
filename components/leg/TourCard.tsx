"use client";
import * as React from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  CalendarDays, MapPin, ShieldCheck, CloudSun, Bed, Utensils,
  ChevronLeft, ChevronRight, ExternalLink, X, Play, Pause,
  Volume2, VolumeX, Maximize2, Minimize2, Bookmark,
} from "lucide-react";
import { CATEGORY_ICON, type TaskCategory } from "@/lib/types";
import { SPRING_UI, TWEEN_FAST, TWEEN_SLOW } from "@/lib/motion";
import { cn, formatDateRange } from "@/lib/utils";
import { RiskBrief } from "./RiskBrief";

export interface PoiPayload {
  name: string;
  lat: number;
  lng: number;
  url: string;
  thumbUrl: string;
  summary: string | null;
  pageUrl: string;
  distanceM: number;
}
export interface HeroPayload {
  url: string;
  thumbUrl: string | null;
  caption: string | null;
  pageTitle: string;
  pageUrl: string;
  source: string;
}
export interface TourFocusPayload {
  kind: "tour_focus";
  location: {
    id: string;
    name: string;
    countryCode: string;
    parentId: string | null;
    parentName: string | null;
    lat: number;
    lng: number;
    arrivalDate: string | null;
    departureDate: string | null;
    status: string;
    description: string | null;
    visaNote: string | null;
    weatherSummary: string | null;
    foodCostNote: string | null;
    riskBrief: string | null;
    predictedLodgingUsdPerNight: number | null;
    predictedDailyUsd: number | null;
  };
  narration: string | null;
  hero: HeroPayload | null;
  pois: PoiPayload[];
  zoom: number;
  tasks: Array<{ id: string; title: string; category: string; priority: string; status: string }>;
}

export type TourMode = "idle" | "playing" | "paused";

interface FocusedSpot {
  kind: "hero" | "poi";
  title: string;
  subtitle: string | null;
  url: string;
  pageUrl: string | null;
  poi: PoiPayload | null;
}

const POI_DWELL_MS = 4500;

export function TourCard({
  focus,
  onSubFocusChange,
  onClose,
  onSaveSpot,
  onRequestRiskBrief,
  tourMode,
  setTourMode,
  voiceMode,
  setVoiceMode,
  expanded,
  setExpanded,
  // Slide controls exposed via a ref so the parent can drive them from keyboard.
  controlRef,
}: {
  focus: TourFocusPayload | null;
  onSubFocusChange: (spot: PoiPayload | null) => void;
  onClose: () => void;
  onSaveSpot: (poi: PoiPayload | null, location: TourFocusPayload["location"]) => void;
  onRequestRiskBrief: () => void;
  tourMode: TourMode;
  setTourMode: (m: TourMode) => void;
  voiceMode: boolean;
  setVoiceMode: (b: boolean) => void;
  expanded: boolean;
  setExpanded: (b: boolean) => void;
  controlRef?: React.MutableRefObject<{ next: () => void; prev: () => void } | null>;
}) {
  const pois = focus?.pois ?? [];
  const slides: FocusedSpot[] = React.useMemo(() => {
    if (!focus) return [];
    const out: FocusedSpot[] = [];
    if (focus.hero?.url) {
      out.push({
        kind: "hero",
        title: focus.location.name,
        subtitle: focus.hero.caption,
        url: focus.hero.url,
        pageUrl: focus.hero.pageUrl,
        poi: null,
      });
    }
    pois.forEach((p) => {
      out.push({
        kind: "poi",
        title: p.name,
        subtitle: p.summary,
        url: p.url,
        pageUrl: p.pageUrl,
        poi: p,
      });
    });
    return out;
  }, [focus, pois]);

  const [slideIdx, setSlideIdx] = React.useState(0);

  // Reset to first slide when focus changes (new stop).
  React.useEffect(() => {
    setSlideIdx(0);
  }, [focus?.location.id, focus?.narration]);

  // Preload the NEXT slide's image so the carousel never shows a blank
  // frame mid-crossfade during the auto-tour.
  React.useEffect(() => {
    const next = slides[slideIdx + 1];
    if (next?.url) {
      const img = new window.Image();
      img.src = next.url;
    }
  }, [slideIdx, slides]);

  // Auto-advance ONLY in 'playing' mode. Stops at the last slide and flips
  // tourMode → 'idle' so the camera doesn't keep moving forever.
  React.useEffect(() => {
    if (tourMode !== "playing") return;
    if (slides.length <= 1) {
      setTourMode("idle");
      return;
    }
    if (slideIdx >= slides.length - 1) {
      // Cycle complete — stop the auto-rotation.
      const t = setTimeout(() => setTourMode("idle"), POI_DWELL_MS);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setSlideIdx((i) => i + 1), POI_DWELL_MS);
    return () => clearTimeout(t);
  }, [tourMode, slideIdx, slides.length, setTourMode]);

  const current = slides[slideIdx] || null;

  // Tell parent which POI to fly the camera to. Hero slide → null = stay at
  // the city's main coordinates.
  React.useEffect(() => {
    onSubFocusChange(current?.poi ?? null);
  }, [current, onSubFocusChange]);

  const goPrev = React.useCallback(() => {
    setTourMode("paused");
    setSlideIdx((i) => (i - 1 + slides.length) % slides.length);
  }, [slides.length, setTourMode]);
  const goNext = React.useCallback(() => {
    setTourMode("paused");
    setSlideIdx((i) => (i + 1) % slides.length);
  }, [slides.length, setTourMode]);

  // Expose imperative control to parent for keyboard shortcuts.
  React.useEffect(() => {
    if (!controlRef) return;
    controlRef.current = { next: goNext, prev: goPrev };
    return () => { if (controlRef) controlRef.current = null; };
  }, [controlRef, goNext, goPrev]);

  const togglePlay = () => {
    if (tourMode === "playing") setTourMode("paused");
    else setTourMode("playing");
  };

  // Expanded covers the map area; default is bottom-left, capped width, with
  // right-padding on mobile so it doesn't sit on the NavigationControl
  // (bottom-right) or the walk-me-through cluster (top-right).
  const cardClass = expanded
    ? "pointer-events-auto absolute inset-2 z-30 mx-auto overflow-hidden surface-glass md:inset-4"
    : "pointer-events-auto absolute bottom-4 left-4 right-16 z-20 max-w-md overflow-hidden surface-glass md:left-6 md:right-auto md:w-[26rem]";

  return (
    <AnimatePresence mode="wait">
      {focus && (
        <motion.div
          key={focus.location.id}
          initial={{ opacity: 0, y: 30, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1, transition: SPRING_UI }}
          exit={{ opacity: 0, y: 24, scale: 0.98, transition: TWEEN_FAST }}
          className={cardClass}
        >
          {/* Hero photo */}
          <div
            className={cn(
              "relative w-full overflow-hidden bg-gradient-to-br from-bg-base to-line cursor-zoom-in",
              expanded ? "aspect-[16/9] md:h-2/3" : "aspect-[16/9]",
            )}
            onClick={() => setExpanded(!expanded)}
            title={expanded ? "Click to shrink" : "Click to expand"}
          >
            <AnimatePresence initial={false}>
              {current ? (
                <motion.img
                  key={current.url}
                  src={current.url}
                  alt={current.title}
                  initial={{ opacity: 0, scale: 1.06 }}
                  animate={{ opacity: 1, scale: 1.0 }}
                  exit={{ opacity: 0, scale: 1.0 }}
                  transition={TWEEN_SLOW}
                  className="absolute inset-0 h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center font-mono text-[11px] uppercase tracking-[.14em] text-text-dim">
                  no photos found · check your network
                </div>
              )}
            </AnimatePresence>

            {/* Top-right control cluster — voice, expand, close. */}
            <div className="absolute right-2 top-2 z-10 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <IconBtn
                title={voiceMode ? "Mute narration" : "Speak narration aloud"}
                onClick={() => setVoiceMode(!voiceMode)}
                active={voiceMode}
              >
                {voiceMode ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
              </IconBtn>
              <IconBtn
                title={expanded ? "Shrink (esc)" : "Expand (click photo)"}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
              </IconBtn>
              <IconBtn title="Close (esc)" onClick={onClose}>
                <X className="h-3 w-3" />
              </IconBtn>
            </div>

            {/* Bottom caption + carousel controls */}
            {current && (
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-bg-raised to-transparent p-3" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">
                      {current.kind === "hero"
                        ? "this place"
                        : `nearby · ${(current.poi!.distanceM / 1000).toFixed(1)} km`}
                    </p>
                    <p className="truncate text-sm font-medium text-text">{current.title}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {slides.length > 1 && (
                      <>
                        <IconBtn title="Previous (←)" onClick={goPrev}>
                          <ChevronLeft className="h-3 w-3" />
                        </IconBtn>
                        <IconBtn
                          title={tourMode === "playing" ? "Pause tour (space)" : "Auto-tour through every photo (space)"}
                          onClick={togglePlay}
                          active={tourMode === "playing"}
                        >
                          {tourMode === "playing" ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                        </IconBtn>
                        <span className="font-mono text-[10px] tabular-nums text-text-dim">
                          {slideIdx + 1}/{slides.length}
                        </span>
                        <IconBtn title="Next (→)" onClick={goNext}>
                          <ChevronRight className="h-3 w-3" />
                        </IconBtn>
                      </>
                    )}
                    {current.poi && (
                      <IconBtn
                        title="Save this spot as a task"
                        onClick={() => onSaveSpot(current.poi, focus.location)}
                      >
                        <Bookmark className="h-3 w-3" />
                      </IconBtn>
                    )}
                    {current.pageUrl && (
                      <a
                        href={current.pageUrl}
                        target="_blank"
                        rel="noreferrer"
                        title="Open Wikipedia article"
                        className="rounded-md border border-line bg-bg-raised/70 p-1 text-text-muted hover:text-text"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Body — only render when not expanded (in expanded the photo is the show) */}
          {!expanded && (
            <div className="space-y-3 p-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">
                  {focus.location.parentName ? `${focus.location.parentName} ·` : ""} {focus.location.countryCode}
                </p>
                <h2 className="mt-0.5 text-xl text-text">{focus.location.name}</h2>
              </div>

              {focus.narration && (
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-text">
                  {focus.narration}
                </p>
              )}

              {current?.kind === "poi" && current.subtitle && (
                <p className="rounded-md border border-line/50 bg-bg-base/30 p-2 text-xs italic text-text-muted">
                  {current.subtitle}
                </p>
              )}

              <DetailGrid focus={focus} />

              {pois.length > 0 && (
                <div className="space-y-1 border-t border-line pt-3">
                  <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">
                    spots near here · {pois.length}
                  </p>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {pois.map((p, i) => {
                      const targetIdx = focus.hero?.url ? i + 1 : i;
                      const active = slideIdx === targetIdx;
                      return (
                        <button
                          key={p.name}
                          type="button"
                          onClick={() => { setTourMode("paused"); setSlideIdx(targetIdx); }}
                          title={p.name}
                          className={cn(
                            "group relative h-12 w-16 shrink-0 overflow-hidden rounded-md border transition-all",
                            active ? "border-accent-cyan ring-1 ring-accent-cyan" : "border-line/60 hover:border-line-strong"
                          )}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={p.thumbUrl}
                            alt={p.name}
                            className="h-full w-full object-cover transition-transform group-hover:scale-105"
                          />
                          <div className="pointer-events-none absolute bottom-0 left-0 right-0 truncate bg-gradient-to-t from-bg-raised/95 to-transparent px-1 pt-2 pb-0.5 font-mono text-[10px] uppercase tracking-[.08em] text-text">
                            {p.name}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Risk + Resilience brief — per-location. Cities get
                  neighborhood-specific intel; country legs get country-wide
                  context. Both are useful and live on different rows. */}
              <div className="border-t border-line pt-3">
                <RiskBrief
                  raw={focus.location.riskBrief}
                  locationName={focus.location.name}
                  onRequest={onRequestRiskBrief}
                />
              </div>

              {focus.tasks.length > 0 && (
                <div className="space-y-1 border-t border-line pt-3">
                  <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">tasks here</p>
                  <ul className="space-y-1">
                    {focus.tasks.slice(0, 4).map((t) => (
                      <li key={t.id} className="flex items-baseline gap-2 text-xs">
                        <span aria-hidden>{CATEGORY_ICON[t.category as TaskCategory] || "•"}</span>
                        <span className="text-text">{t.title}</span>
                        <span className="ml-auto font-mono text-[10px] uppercase tracking-[.08em] text-text-dim">
                          {t.priority} · {t.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function IconBtn({
  children, onClick, title, active,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cn(
        "rounded-md border p-1 transition-colors duration-fast",
        active
          ? "border-accent-cyan/50 bg-accent-cyan/10 text-accent-cyan"
          : "border-line bg-bg-raised/70 text-text-muted hover:text-text"
      )}
    >
      {children}
    </button>
  );
}

function DetailGrid({ focus }: { focus: TourFocusPayload }) {
  const items: Array<{ icon: React.ElementType; label: string; value: string | null }> = [
    {
      icon: CalendarDays,
      label: "dates",
      value: focus.location.arrivalDate || focus.location.departureDate
        ? formatDateRange(focus.location.arrivalDate, focus.location.departureDate)
        : null,
    },
    { icon: ShieldCheck, label: "visa", value: focus.location.visaNote },
    { icon: CloudSun, label: "weather", value: focus.location.weatherSummary },
    {
      icon: Bed,
      label: "lodging/night",
      value: focus.location.predictedLodgingUsdPerNight != null
        ? `$${Math.round(focus.location.predictedLodgingUsdPerNight)}`
        : null,
    },
    {
      icon: Utensils,
      label: "daily",
      value: focus.location.predictedDailyUsd != null
        ? `$${Math.round(focus.location.predictedDailyUsd)}`
        : focus.location.foodCostNote,
    },
    { icon: MapPin, label: "status", value: focus.location.status },
  ].filter((x) => x.value);

  if (items.length === 0) return null;

  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((it) => {
        const Icon = it.icon;
        return (
          <div
            key={it.label}
            className="flex items-baseline gap-2 rounded-md border border-line/60 bg-bg-base/40 px-2 py-1.5"
          >
            <Icon className="mt-0.5 h-3 w-3 shrink-0 text-text-dim" />
            <div className="flex min-w-0 flex-col">
              <span className="font-mono text-[10px] uppercase tracking-[.08em] text-text-dim">{it.label}</span>
              <span className="truncate text-xs text-text">{it.value}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
