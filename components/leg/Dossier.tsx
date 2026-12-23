"use client";
import * as React from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  CalendarDays, MapPin, ShieldCheck, CloudSun, Bed, Utensils, Moon,
  ChevronLeft, ChevronRight, ExternalLink, X, Bookmark, Sparkles,
  Maximize2, Plus, Loader2, Ticket, Check, Volume2, VolumeX,
} from "lucide-react";
import { CATEGORY_ICON, type TaskCategory } from "@/lib/types";
import { SPRING_UI, TWEEN_FAST, TWEEN_SLOW } from "@/lib/motion";
import { cn, formatDateRange } from "@/lib/utils";
import { RiskBrief } from "./RiskBrief";
import type { TourFocusPayload, PoiPayload, TourMode } from "./TourCard";

export interface DossierPick {
  id: string;
  locationId: string | null;
  kind: string;
  title: string;
  summary: string | null;
  url: string;
  photoUrl: string | null;
  priceUsd: number | null;
  source: string | null;
  taskId: string | null;
  location?: { id: string; name: string; parent?: { name: string } | null } | null;
}

interface FocusedSpot {
  kind: "hero" | "poi";
  title: string;
  subtitle: string | null;
  url: string;
  pageUrl: string | null;
  poi: PoiPayload | null;
}

function nightsBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const d = (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
  return d > 0 ? Math.round(d) : null;
}

/**
 * The docked country dossier — the left column of the deep-dive.
 * A solid, scrollable "paper in the dark" panel: cinematic hero + spot
 * carousel, key stats, a spots gallery (click → big photo + fly map),
 * the to-do/alert stack, a Scout-fed "things to do" feed, and the safety
 * brief. Presentational; all map interaction is delegated to callbacks.
 */
export function Dossier({
  focus,
  picks,
  onSelectSpot,
  onSaveSpot,
  onRequestRiskBrief,
  onFindActivities,
  onPromotePick,
  findingActivities,
  tourMode,
  voiceMode,
  setVoiceMode,
  activeSlide,
  setActiveSlide,
}: {
  focus: TourFocusPayload | null;
  picks: DossierPick[];
  onSelectSpot: (poi: PoiPayload | null) => void;
  onSaveSpot: (poi: PoiPayload | null, location: TourFocusPayload["location"]) => void;
  onRequestRiskBrief: () => void;
  onFindActivities: () => void;
  onPromotePick: (pick: DossierPick) => void;
  findingActivities: boolean;
  tourMode: TourMode;
  voiceMode: boolean;
  setVoiceMode: (b: boolean) => void;
  // Slide index is lifted so the parent can drive it from map/keyboard too.
  activeSlide: number;
  setActiveSlide: (updater: number | ((i: number) => number)) => void;
}) {
  const pois = focus?.pois ?? [];
  const slides: FocusedSpot[] = React.useMemo(() => {
    if (!focus) return [];
    const out: FocusedSpot[] = [];
    if (focus.hero?.url) {
      out.push({
        kind: "hero", title: focus.location.name, subtitle: focus.hero.caption,
        url: focus.hero.url, pageUrl: focus.hero.pageUrl, poi: null,
      });
    }
    pois.forEach((p) => out.push({
      kind: "poi", title: p.name, subtitle: p.summary, url: p.url, pageUrl: p.pageUrl, poi: p,
    }));
    return out;
  }, [focus, pois]);

  const [lightbox, setLightbox] = React.useState(false);

  // Reset to the hero slide whenever the focused location changes.
  React.useEffect(() => { setActiveSlide(0); }, [focus?.location.id, setActiveSlide]);

  // Preload the next image so carousel crossfades never flash blank.
  React.useEffect(() => {
    const next = slides[activeSlide + 1];
    if (next?.url) { const img = new window.Image(); img.src = next.url; }
  }, [activeSlide, slides]);

  const current = slides[activeSlide] || null;
  const heroOffset = focus?.hero?.url ? 1 : 0;

  const selectPoi = React.useCallback((p: PoiPayload, idx: number) => {
    setActiveSlide(idx);
    onSelectSpot(p);
  }, [onSelectSpot, setActiveSlide]);

  const goPrev = React.useCallback(() => setActiveSlide((i) => (i - 1 + slides.length) % slides.length), [slides.length, setActiveSlide]);
  const goNext = React.useCallback(() => setActiveSlide((i) => (i + 1) % slides.length), [slides.length, setActiveSlide]);

  // Lightbox keyboard: esc closes, ←/→ steps. Scoped to when it's open so it
  // never fights the map's own arrow-key panning.
  React.useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(false);
      else if (e.key === "ArrowLeft") goPrev();
      else if (e.key === "ArrowRight") goNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, goPrev, goNext]);

  if (!focus) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <MapPin className="h-5 w-5 text-text-dim" />
        <p className="text-label text-text-dim">select a stop to open its dossier</p>
      </div>
    );
  }

  const loc = focus.location;
  const nights = nightsBetween(loc.arrivalDate, loc.departureDate);
  const legPicks = picks.filter((p) => p.kind === "ACTIVITY");

  const stats: Array<{ icon: React.ElementType; label: string; value: string }> = [];
  if (loc.arrivalDate || loc.departureDate) stats.push({ icon: CalendarDays, label: "dates", value: formatDateRange(loc.arrivalDate, loc.departureDate) });
  if (nights != null) stats.push({ icon: Moon, label: "nights", value: `${nights}` });
  if (loc.predictedDailyUsd != null) stats.push({ icon: Utensils, label: "per day", value: `$${Math.round(loc.predictedDailyUsd)}` });
  else if (loc.foodCostNote) stats.push({ icon: Utensils, label: "food", value: loc.foodCostNote });
  if (loc.predictedLodgingUsdPerNight != null) stats.push({ icon: Bed, label: "lodging/nt", value: `$${Math.round(loc.predictedLodgingUsdPerNight)}` });
  if (loc.visaNote) stats.push({ icon: ShieldCheck, label: "visa", value: loc.visaNote });
  if (loc.weatherSummary) stats.push({ icon: CloudSun, label: "weather", value: loc.weatherSummary });
  stats.push({ icon: MapPin, label: "status", value: loc.status });

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg-base/95">
      {/* ── Cinematic hero ─────────────────────────────────────────── */}
      <div className="relative shrink-0">
        <div
          className="group relative aspect-[16/10] w-full cursor-zoom-in overflow-hidden bg-gradient-to-br from-bg-raised to-line"
          onClick={() => current?.url && setLightbox(true)}
          title="Click to enlarge"
        >
          <AnimatePresence initial={false}>
            {current?.url ? (
              <motion.img
                key={current.url}
                src={current.url}
                alt={current.title}
                initial={{ opacity: 0, scale: 1.06 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={TWEEN_SLOW}
                className="absolute inset-0 h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center font-mono text-[11px] uppercase tracking-[.14em] text-text-dim">
                gathering photos…
              </div>
            )}
          </AnimatePresence>
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-bg-base via-bg-base/10 to-transparent" />

          {/* Identity, over the image */}
          <div className="absolute inset-x-0 bottom-0 p-4">
            <p className="text-label text-text-dim/90">
              {loc.parentName ? `${loc.parentName} · ` : ""}{loc.countryCode}
              {current?.kind === "poi" && current.poi ? ` · nearby · ${(current.poi.distanceM / 1000).toFixed(1)} km` : ""}
            </p>
            <h1 className="mt-0.5 text-2xl font-medium leading-tight text-text drop-shadow">
              {current?.kind === "poi" ? current.title : loc.name}
            </h1>
          </div>

          {/* enlarge hint */}
          {current?.url && (
            <div className="absolute right-2 top-2 rounded-md border border-line/60 bg-bg-base/70 p-1 text-text-muted opacity-0 backdrop-blur-sm transition-opacity duration-fast group-hover:opacity-100">
              <Maximize2 className="h-3 w-3" />
            </div>
          )}

          {/* carousel controls */}
          {slides.length > 1 && (
            <div className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 items-center justify-between px-1.5" onClick={(e) => e.stopPropagation()}>
              <CarouselBtn onClick={goPrev} title="Previous photo (←)"><ChevronLeft className="h-4 w-4" /></CarouselBtn>
              <CarouselBtn onClick={goNext} title="Next photo (→)"><ChevronRight className="h-4 w-4" /></CarouselBtn>
            </div>
          )}
        </div>
        {slides.length > 1 && (
          <div className="flex items-center justify-center gap-1 bg-bg-base py-1.5">
            {slides.slice(0, 12).map((_, i) => (
              <span key={i} className={cn("h-1 rounded-full transition-all duration-fast", i === activeSlide ? "w-4 bg-accent-cyan" : "w-1 bg-line-strong")} />
            ))}
          </div>
        )}
      </div>

      {/* ── Scrollable body ────────────────────────────────────────── */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {focus.narration && (
          <p className="whitespace-pre-wrap border-l-2 border-accent-violet/50 pl-3 text-sm leading-relaxed text-text">
            {focus.narration}
          </p>
        )}
        {current?.kind === "poi" && current.subtitle && (
          <p className="rounded-md border border-line/50 bg-bg-raised/40 p-2.5 text-xs italic leading-relaxed text-text-muted">
            {current.subtitle}
          </p>
        )}
        {current?.kind === "hero" && loc.description && (
          <p className="text-sm leading-relaxed text-text-muted">{loc.description}</p>
        )}

        {/* Stats */}
        <div className="grid grid-cols-2 gap-2">
          {stats.map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.label} className="flex items-start gap-2 rounded-lg border border-line/60 bg-bg-raised/40 px-2.5 py-2">
                <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-cyan" />
                <div className="min-w-0">
                  <div className="text-label text-text-dim">{s.label}</div>
                  <div className="truncate text-xs text-text" title={s.value}>{s.value}</div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Spots gallery */}
        {pois.length > 0 && (
          <Section title="spots" count={pois.length} icon={MapPin}>
            <div className="grid grid-cols-2 gap-2">
              {pois.map((p, i) => {
                const idx = i + heroOffset;
                const active = activeSlide === idx;
                return (
                  <button
                    key={`${p.name}-${i}`}
                    type="button"
                    onClick={() => selectPoi(p, idx)}
                    title={`${p.name} — fly here`}
                    className={cn(
                      "group relative aspect-[4/3] overflow-hidden rounded-lg border text-left transition-all duration-fast",
                      active ? "border-accent-cyan ring-1 ring-accent-cyan" : "border-line/60 hover:border-line-strong",
                    )}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.thumbUrl} alt={p.name} className="h-full w-full object-cover transition-transform duration-slow group-hover:scale-105" />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-bg-base/95 via-bg-base/40 to-transparent px-2 pb-1.5 pt-4">
                      <p className="truncate text-[11px] font-medium text-text">{p.name}</p>
                    </div>
                  </button>
                );
              })}
            </div>
            {current?.poi && (
              <button
                type="button"
                onClick={() => onSaveSpot(current.poi, loc)}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-line bg-bg-raised/60 px-2.5 py-1.5 text-label text-text-muted transition-colors duration-fast hover:text-text"
              >
                <Bookmark className="h-3 w-3" /> save “{current.title}” to plan
              </button>
            )}
          </Section>
        )}

        {/* To-do / alerts */}
        <Section
          title="need to do here"
          count={focus.tasks.length || undefined}
          icon={Check}
          accent={focus.tasks.some((t) => t.priority === "P0") ? "amber" : undefined}
        >
          {focus.tasks.length === 0 ? (
            <p className="text-xs text-text-dim">Nothing outstanding here yet. Compass adds prep items as it learns the plan.</p>
          ) : (
            <ul className="space-y-1.5">
              {focus.tasks.slice(0, 8).map((t) => (
                <li key={t.id} className="flex items-start gap-2 rounded-md border border-line/50 bg-bg-raised/30 px-2.5 py-1.5 text-xs">
                  <span aria-hidden className="mt-px">{CATEGORY_ICON[t.category as TaskCategory] || "•"}</span>
                  <span className="min-w-0 flex-1 text-text">{t.title}</span>
                  <span className={cn(
                    "shrink-0 rounded px-1 py-px font-mono text-[9px] uppercase tracking-[.06em]",
                    t.priority === "P0" ? "bg-accent-red/15 text-accent-red"
                      : t.priority === "P1" ? "bg-accent-amber/15 text-accent-amber"
                      : "bg-line text-text-dim",
                  )}>{t.priority}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Things to do — Scout-fed activity picks */}
        <Section title="things to do" count={legPicks.length || undefined} icon={Ticket} accent="violet">
          {legPicks.length === 0 ? (
            <div className="space-y-2">
              <p className="text-xs text-text-dim">
                No activities scouted yet. Have Compass send Scout to find current, fun things to do around here.
              </p>
              <button
                type="button"
                onClick={onFindActivities}
                disabled={findingActivities}
                className="inline-flex items-center gap-1.5 rounded-md border border-accent-violet/40 bg-accent-violet/10 px-2.5 py-1.5 text-label text-accent-violet transition-colors duration-fast hover:bg-accent-violet/20 disabled:opacity-60"
              >
                {findingActivities ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                {findingActivities ? "Scout is looking…" : "Find things to do"}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {legPicks.map((p) => (
                <div key={p.id} className="overflow-hidden rounded-lg border border-line/60 bg-bg-raised/40">
                  <div className="flex gap-2.5 p-2">
                    {p.photoUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.photoUrl} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium leading-snug text-text">{p.title}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-text-dim">
                        {p.location?.name && <span>{p.location.name}</span>}
                        {p.priceUsd != null && <span className="text-accent-cyan">${Math.round(p.priceUsd)}</span>}
                        {p.source && <span className="truncate">{p.source}</span>}
                      </div>
                      {p.summary && <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-text-muted">{p.summary}</p>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 border-t border-line/50 px-2 py-1">
                    <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-text-muted hover:text-text">
                      <ExternalLink className="h-3 w-3" /> open
                    </a>
                    <button
                      type="button"
                      onClick={() => onPromotePick(p)}
                      disabled={!!p.taskId}
                      className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-accent-cyan hover:bg-accent-cyan/10 disabled:text-text-dim"
                    >
                      {p.taskId ? <><Check className="h-3 w-3" /> in plan</> : <><Plus className="h-3 w-3" /> add to plan</>}
                    </button>
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={onFindActivities}
                disabled={findingActivities}
                className="inline-flex items-center gap-1.5 text-label text-text-dim transition-colors duration-fast hover:text-accent-violet disabled:opacity-60"
              >
                {findingActivities ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                {findingActivities ? "Scout is looking…" : "scout more"}
              </button>
            </div>
          )}
        </Section>

        {/* Safety */}
        <Section title="safety" icon={ShieldCheck}>
          <RiskBrief raw={loc.riskBrief} locationName={loc.name} onRequest={onRequestRiskBrief} />
        </Section>
      </div>

      {/* ── Lightbox ───────────────────────────────────────────────── */}
      <AnimatePresence>
        {lightbox && current?.url && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={TWEEN_FAST}
            className="fixed inset-0 z-50 flex flex-col bg-bg-base/95 backdrop-blur-md"
            onClick={() => setLightbox(false)}
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <p className="text-label text-text-dim">{current.kind === "hero" ? loc.name : `${current.title}`}</p>
                {current.subtitle && <p className="mt-0.5 max-w-2xl truncate text-xs text-text-muted">{current.subtitle}</p>}
              </div>
              <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                {typeof window !== "undefined" && "speechSynthesis" in window && focus.narration && (
                  <CarouselBtn onClick={() => setVoiceMode(!voiceMode)} title={voiceMode ? "Mute" : "Read aloud"}>
                    {voiceMode ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                  </CarouselBtn>
                )}
                {current.pageUrl && (
                  <a href={current.pageUrl} target="_blank" rel="noreferrer" className="rounded-md border border-line bg-bg-raised/70 p-1.5 text-text-muted hover:text-text" title="Open article">
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}
                <CarouselBtn onClick={() => setLightbox(false)} title="Close (esc)"><X className="h-4 w-4" /></CarouselBtn>
              </div>
            </div>
            <div className="relative flex min-h-0 flex-1 items-center justify-center p-4" onClick={(e) => e.stopPropagation()}>
              <AnimatePresence initial={false} mode="wait">
                <motion.img
                  key={current.url}
                  src={current.url}
                  alt={current.title}
                  initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}
                  transition={TWEEN_FAST}
                  className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
                />
              </AnimatePresence>
              {slides.length > 1 && (
                <>
                  <button onClick={goPrev} className="absolute left-4 rounded-full border border-line bg-bg-base/80 p-2 text-text-muted hover:text-text" title="Previous (←)"><ChevronLeft className="h-5 w-5" /></button>
                  <button onClick={goNext} className="absolute right-4 rounded-full border border-line bg-bg-base/80 p-2 text-text-muted hover:text-text" title="Next (→)"><ChevronRight className="h-5 w-5" /></button>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function CarouselBtn({ children, onClick, title }: { children: React.ReactNode; onClick: () => void; title: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="pointer-events-auto rounded-full border border-line/60 bg-bg-base/70 p-1.5 text-text-muted backdrop-blur-sm transition-colors duration-fast hover:text-text"
    >
      {children}
    </button>
  );
}

function Section({
  title, count, icon: Icon, accent, children,
}: {
  title: string;
  count?: number;
  icon: React.ElementType;
  accent?: "violet" | "amber";
  children: React.ReactNode;
}) {
  const tone = accent === "violet" ? "text-accent-violet" : accent === "amber" ? "text-accent-amber" : "text-text-dim";
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Icon className={cn("h-3 w-3", tone)} />
        <h3 className={cn("text-label", tone)}>{title}</h3>
        {count != null && <span className="text-label text-text-dim">· {count}</span>}
      </div>
      {children}
    </section>
  );
}
