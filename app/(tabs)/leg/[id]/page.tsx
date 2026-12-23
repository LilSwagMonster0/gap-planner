"use client";
import * as React from "react";
import { use as usePromise } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Compass, Play, Image as ImageIcon } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { EdgePanel } from "@/components/map/EdgePanel";
import { Dossier, type DossierPick } from "@/components/leg/Dossier";
import type { TourFocusPayload, PoiPayload, TourMode } from "@/components/leg/TourCard";
import { LegStoryboard } from "@/components/leg/LegStoryboard";
import { InsightToasts } from "@/components/leg/InsightToasts";
import { PhotoWall } from "@/components/leg/PhotoWall";
import { MapStyleSwitcher } from "@/components/leg/MapStyleSwitcher";
import type { ActiveStop, LegLocation, LegEdge, SubFocus, Transit } from "@/components/leg/LegMap";
import type { MapStyleKey } from "@/lib/map-styles";
import { Button } from "@/components/ui/button";
import { RadarLoader } from "@/components/ui/loader";
import { Skeleton } from "@/components/ui/skeleton";
import { safeJSON } from "@/lib/utils";

const LegMap = dynamic(() => import("@/components/leg/LegMap").then((m) => m.LegMap), { ssr: false });

interface TripData {
  trip: { id: string; name: string };
  locations: LegLocation[];
  edges: LegEdge[];
}

interface SessionDetail {
  id: string;
  title: string;
  messages: Array<{
    id: string;
    role: string;
    content: string;
    toolCalls: string | null;
    streaming?: boolean;
    createdAt: string;
  }>;
}

interface ToolCallShape {
  id: string;
  name: string;
  input?: any;
  output?: any;
  status?: string;
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export default function LegDeepDivePage({ params }: { params: Promise<{ id: string }> }) {
  const { id: legId } = usePromise(params);
  const qc = useQueryClient();

  const { data: trip } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    staleTime: 30_000,
  });

  // Activity picks (Scout finds; the owner promotes). Fetched trip-wide and
  // filtered to this leg + its cities client-side — the set is small.
  const { data: picksData } = useQuery<{ picks: DossierPick[] }>({
    queryKey: ["picks"],
    queryFn: async () => {
      const r = await fetch("/api/picks");
      if (!r.ok) return { picks: [] };
      return r.json();
    },
    staleTime: 30_000,
  });

  const [sessionId, setSessionId] = React.useState<string | null>(null);
  const [sessionError, setSessionError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/leg-session?legId=${encodeURIComponent(legId)}`);
        if (!r.ok) { setSessionError(`session ${r.status}`); return; }
        const j = await r.json();
        if (!cancelled) setSessionId(j.sessionId);
      } catch (e: any) {
        if (!cancelled) setSessionError(String(e?.message || e));
      }
    })();
    return () => { cancelled = true; };
  }, [legId]);

  // Poll only while Compass is actively streaming — the ChatPanel SSE tail
  // plus invalidation covers idle updates.
  const { data: session } = useQuery<SessionDetail>({
    queryKey: ["session", sessionId],
    queryFn: async () => {
      const r = await fetch(`/api/sessions/${sessionId}`);
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    enabled: !!sessionId,
    refetchInterval: (q) => {
      const d = q.state.data as SessionDetail | undefined;
      return d?.messages.some((m) => m.streaming) ? 700 : false;
    },
  });

  const [activeStop, setActiveStop] = React.useState<ActiveStop | null>(null);
  const [subFocus, setSubFocus] = React.useState<SubFocus | null>(null);
  const [focus, setFocus] = React.useState<TourFocusPayload | null>(null);
  const [tourMode, setTourMode] = React.useState<TourMode>("idle");
  const [voiceMode, setVoiceMode] = React.useState(false);
  const [activeSlide, setActiveSlide] = React.useState(0);
  const [flashEdgeId, setFlashEdgeId] = React.useState<string | null>(null);
  const [transit, setTransit] = React.useState<Transit | null>(null);
  const [mapStyleKey, setMapStyleKey] = React.useState<MapStyleKey>("dark");
  const [photoWallOpen, setPhotoWallOpen] = React.useState(false);
  const [selectedEdgeId, setSelectedEdgeId] = React.useState<string | null>(null);
  // Scout-is-looking spinner for the "Find things to do" action.
  const [findingActivities, setFindingActivities] = React.useState(false);
  // Optimistic "in plan" markers for promoted picks (no PATCH endpoint; local).
  const [promotedPickIds, setPromotedPickIds] = React.useState<Set<string>>(new Set());
  const lastSeenToolId = React.useRef<string | null>(null);
  const previousActiveStopId = React.useRef<string | null>(null);
  const transitClearTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const findingTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Persist map style preference.
  React.useEffect(() => {
    const stored = localStorage.getItem("gp.tour.mapStyle") as MapStyleKey | null;
    if (stored) setMapStyleKey(stored);
  }, []);
  React.useEffect(() => {
    localStorage.setItem("gp.tour.mapStyle", mapStyleKey);
  }, [mapStyleKey]);

  // Persist voice preference across page loads.
  React.useEffect(() => {
    const stored = localStorage.getItem("gp.tour.voice");
    if (stored === "1") setVoiceMode(true);
  }, []);
  React.useEffect(() => {
    localStorage.setItem("gp.tour.voice", voiceMode ? "1" : "0");
  }, [voiceMode]);

  // Speak narration aloud when voice mode is on. Cancel previous on new focus.
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    if (!voiceMode || !focus?.narration) {
      window.speechSynthesis.cancel();
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(focus.narration);
    u.rate = 1.0;
    u.pitch = 1.0;
    window.speechSynthesis.speak(u);
    return () => window.speechSynthesis.cancel();
  }, [focus?.location.id, focus?.narration, voiceMode]);

  // Fly the map to a spot when it's picked in the dossier. Null = stay put.
  const handleSelectSpot = React.useCallback((poi: PoiPayload | null) => {
    if (!poi) { setSubFocus(null); return; }
    setSubFocus({ lat: poi.lat, lng: poi.lng, zoom: 13.5, name: poi.name });
  }, []);

  // The user grabbed the map mid-transit (or we need a hard reset): drop the
  // transit + flash immediately and leave the camera where it is.
  const onTransitAborted = React.useCallback(() => {
    if (transitClearTimer.current) {
      clearTimeout(transitClearTimer.current);
      transitClearTimer.current = null;
    }
    setTransit(null);
    setFlashEdgeId(null);
  }, []);
  React.useEffect(() => () => {
    if (transitClearTimer.current) clearTimeout(transitClearTimer.current);
    if (findingTimer.current) clearTimeout(findingTimer.current);
  }, []);

  // Commit a stop AND its transit in the SAME synchronous update, so LegMap
  // sees them together on the first render of the new stop. This is what
  // kills the old flyTo-vs-jumpTo fight: the camera has exactly one driver
  // per hop, decided before anything renders.
  const commitStop = React.useCallback((locationId: string, zoom?: number) => {
    const prev = previousActiveStopId.current;
    previousActiveStopId.current = locationId;
    const nonce = Date.now();

    let nextTransit: Transit | null = null;
    let nextFlash: string | null = null;
    if (trip && prev && prev !== locationId) {
      const edge = trip.edges.find(
        (e) =>
          (e.fromLocationId === prev && e.toLocationId === locationId) ||
          (e.toLocationId === prev && e.fromLocationId === locationId),
      );
      const fromLoc = trip.locations.find((l) => l.id === prev);
      const toLoc = trip.locations.find((l) => l.id === locationId);
      if (edge && fromLoc && toLoc) {
        const distKm = haversineKm(fromLoc, toLoc);
        const durationMs = Math.min(5000, Math.max(2400, 1800 + distKm * 0.2));
        nextTransit = {
          fromCoord: { lat: fromLoc.lat, lng: fromLoc.lng },
          toCoord: { lat: toLoc.lat, lng: toLoc.lng },
          fromZoom: fromLoc.parentId ? 9.5 : 4.5,
          toZoom: zoom ?? (toLoc.parentId ? 10 : 4.5),
          edgeId: edge.id,
          durationMs,
          nonce,
        };
        nextFlash = edge.id;
      }
    }

    if (transitClearTimer.current) clearTimeout(transitClearTimer.current);
    setActiveStop({ locationId, zoom, nonce });
    setTransit(nextTransit);
    setFlashEdgeId(nextFlash);
    if (nextTransit) {
      transitClearTimer.current = setTimeout(() => {
        transitClearTimer.current = null;
        setTransit(null);
        setFlashEdgeId(null);
      }, nextTransit.durationMs + 400);
    }
  }, [trip]);

  // User-driven focus → idle. Also aborts any in-flight Compass turn so its
  // next tour_focus doesn't hijack the user's selection.
  const userFocusAbort = React.useRef<AbortController | null>(null);
  const userFocusLocation = React.useCallback(async (locationId: string) => {
    setSubFocus(null);
    setTourMode("idle");
    commitStop(locationId);
    const liveLoc = trip?.locations.find((l) => l.id === locationId);
    if (liveLoc) {
      setFocus({
        kind: "tour_focus",
        location: {
          id: liveLoc.id,
          name: liveLoc.name,
          countryCode: liveLoc.countryCode,
          parentId: liveLoc.parentId,
          parentName: null,
          lat: liveLoc.lat,
          lng: liveLoc.lng,
          arrivalDate: liveLoc.arrivalDate,
          departureDate: liveLoc.departureDate,
          status: liveLoc.status,
          description: null,
          visaNote: null,
          weatherSummary: null,
          foodCostNote: null,
          riskBrief: null,
          predictedLodgingUsdPerNight: null,
          predictedDailyUsd: null,
        },
        narration: null,
        hero: null,
        pois: [],
        zoom: liveLoc.parentId ? 10 : 4.2,
        tasks: [],
      });
    }
    if (sessionId) {
      fetch(`/api/chat/abort?sessionId=${encodeURIComponent(sessionId)}`, { method: "POST" }).catch(() => {});
    }
    userFocusAbort.current?.abort();
    const ac = new AbortController();
    userFocusAbort.current = ac;
    try {
      const r = await fetch(`/api/tour-focus/${locationId}`, { signal: ac.signal });
      if (!r.ok) return;
      const payload = (await r.json()) as TourFocusPayload;
      if (ac.signal.aborted) return;
      setFocus(payload);
    } catch { /* aborted */ }
  }, [trip, sessionId, commitStop]);

  // Compass-driven tour focus (with narration) → playing mode for one cycle.
  React.useEffect(() => {
    if (!session) return;
    const tourCalls: Array<TourFocusPayload & { _toolId: string }> = [];
    for (const m of session.messages) {
      if (m.role !== "ASSISTANT") continue;
      const tcs = safeJSON<ToolCallShape[]>(m.toolCalls, []);
      for (const tc of tcs) {
        if (tc.name !== "tour_focus") continue;
        if (tc.status !== "ok" || !tc.output) continue;
        const out = tc.output as TourFocusPayload;
        if (out?.kind !== "tour_focus") continue;
        tourCalls.push({ ...out, _toolId: tc.id });
      }
    }
    if (tourCalls.length === 0) return;
    const lastIdx = lastSeenToolId.current
      ? tourCalls.findIndex((t) => t._toolId === lastSeenToolId.current)
      : -1;
    const fresh = tourCalls.slice(lastIdx + 1);
    if (fresh.length === 0) return;
    const newest = fresh[fresh.length - 1];
    if (tourMode === "idle") {
      lastSeenToolId.current = newest._toolId;
      return;
    }
    lastSeenToolId.current = newest._toolId;
    commitStop(newest.location.id, newest.zoom);
    setSubFocus(null);
    setFocus(newest);
    if (newest.narration) setTourMode("playing");
  }, [session, tourMode, commitStop]);

  const leg = trip?.locations.find((l) => l.id === legId && !l.parentId);
  const children = React.useMemo(
    () => (trip ? trip.locations.filter((l) => l.parentId === legId && l.status !== "DROPPED") : []),
    [trip, legId],
  );

  // Picks scoped to this leg + its cities, with optimistic "in plan" markers.
  const legPicks = React.useMemo<DossierPick[]>(() => {
    const ids = new Set<string>([legId, ...children.map((c) => c.id)]);
    return (picksData?.picks ?? [])
      .filter((p) => p.locationId && ids.has(p.locationId))
      .map((p) => (promotedPickIds.has(p.id) ? { ...p, taskId: p.taskId ?? "local" } : p));
  }, [picksData, legId, children, promotedPickIds]);

  const onJumpStop = React.useCallback((id: string) => {
    userFocusLocation(id);
  }, [userFocusLocation]);

  // Drag-to-reorder cities — debounced. If a tour is running, rebuild its
  // stops to follow the new storyboard order.
  const reorderTimerRef = React.useRef<NodeJS.Timeout | null>(null);
  const onReorderCities = React.useCallback((cityIds: string[]) => {
    if (reorderTimerRef.current) clearTimeout(reorderTimerRef.current);
    reorderTimerRef.current = setTimeout(async () => {
      try {
        await fetch("/api/locations/sub-reorder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ parentId: legId, ids: cityIds }),
        });
        qc.invalidateQueries({ queryKey: ["trip"] });
        if (sessionId) {
          fetch("/api/tour/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId, legId, preserveCursor: true }),
          }).catch(() => {});
        }
      } catch (e) { console.error(e); }
    }, 600);
  }, [qc, legId, sessionId]);

  // Ask Compass to research a per-location safety brief.
  const onRequestRiskBrief = React.useCallback(async () => {
    if (!sessionId || !focus) return;
    const target = focus.location;
    const isCountry = !target.parentId;
    const scopeHint = isCountry ? `country leg` : `city within ${target.parentName ?? "the leg"}`;
    const research = isCountry
      ? `country-wide scams, safe vs avoid regions, US embassy phone+address, local emergency number, cultural dos/don'ts, health tips, money tips`
      : `${target.name}-specific scams (taxi/ATM/tourist traps unique to this city), safe vs sketchy NEIGHBORHOODS within ${target.name}, nearest US consulate or embassy contact, ${target.name}-specific cultural notes, local-to-${target.name} health hazards, money-handling specifics for ${target.name}`;
    try {
      await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          message:
            `Research a Risk + Resilience brief for ${target.name} (${scopeHint}, id="${target.id}"). ` +
            `Use Scout: ${research}. ` +
            `Then call set_risk_brief with location_id="${target.id}" and structured fields. Don't write a wall of chat — the data goes in the tool.`,
        }),
      });
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    } catch (e) { console.error(e); }
  }, [sessionId, focus, qc]);

  // Ask Compass to send Scout after fun activities for this leg's cities and
  // save each as an ACTIVITY pick. Chat path (Max CLI) — no Tavily needed.
  const onFindActivities = React.useCallback(async () => {
    if (!sessionId || !leg) return;
    setFindingActivities(true);
    if (findingTimer.current) clearTimeout(findingTimer.current);
    // Safety valve — clear the spinner even if the stream signal is missed.
    findingTimer.current = setTimeout(() => setFindingActivities(false), 90_000);
    const cityList = children.length
      ? children.map((c) => c.name).join(", ")
      : leg.name;
    try {
      await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          message:
            `Send Scout to find 4–6 current, genuinely fun, well-reviewed things to do across ${leg.name} (cities: ${cityList}). ` +
            `Favor experiences with photos, prices, and real booking/info URLs. ` +
            `For each solid result, call save_pick with kind="ACTIVITY", the matching city's location_id, a punchy title, a one-line summary, the real url, photoUrl if you have one, and priceUsd if known. ` +
            `Keep chat brief — the finds should land as pick cards on my dossier, not a wall of text.`,
        }),
      });
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    } catch (e) {
      console.error(e);
      setFindingActivities(false);
    }
  }, [sessionId, leg, children, qc]);

  // Clear the "Scout is looking" spinner when the assistant turn ends, and
  // pull fresh picks in case save_pick landed.
  const wasStreamingRef = React.useRef(false);
  React.useEffect(() => {
    const streaming = session?.messages.some((m) => m.streaming) ?? false;
    if (wasStreamingRef.current && !streaming) {
      setFindingActivities(false);
      qc.invalidateQueries({ queryKey: ["picks"] });
    }
    wasStreamingRef.current = streaming;
  }, [session, qc]);

  // Save a spot (POI) as a task pinned to the current location.
  const onSaveSpot = React.useCallback(async (poi: PoiPayload | null, location: TourFocusPayload["location"]) => {
    if (!poi) return;
    try {
      const r = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: "MISC",
          title: `Visit ${poi.name}`,
          notes: `${poi.summary || ""}\n\n${poi.pageUrl}`,
          locationId: location.id,
          priority: "P2",
        }),
      });
      if (r.ok) qc.invalidateQueries({ queryKey: ["tasks"] });
    } catch (e) { console.error(e); }
  }, [qc]);

  // Promote an activity pick to a task (optimistic "in plan" marker).
  const onPromotePick = React.useCallback(async (pick: DossierPick) => {
    setPromotedPickIds((s) => new Set(s).add(pick.id));
    try {
      const r = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: "MISC",
          title: `Do: ${pick.title}`,
          notes: [pick.summary, pick.url].filter(Boolean).join("\n\n"),
          locationId: pick.locationId,
          priority: "P2",
        }),
      });
      if (r.ok) qc.invalidateQueries({ queryKey: ["tasks"] });
      else setPromotedPickIds((s) => { const n = new Set(s); n.delete(pick.id); return n; });
    } catch (e) {
      console.error(e);
      setPromotedPickIds((s) => { const n = new Set(s); n.delete(pick.id); return n; });
    }
  }, [qc]);

  // Server-driven walkthrough. /api/tour/start persists stops in storyboard
  // order and inserts the first tour_focus; the polling effect picks it up.
  const startWalkthrough = React.useCallback(async () => {
    if (!sessionId || !leg) return;
    setTourMode("playing");
    if (session) {
      let latestId: string | null = null;
      for (const m of session.messages) {
        if (m.role !== "ASSISTANT") continue;
        const tcs = safeJSON<ToolCallShape[]>(m.toolCalls, []);
        for (const tc of tcs) {
          if (tc.name === "tour_focus" && tc.status === "ok") latestId = tc.id;
        }
      }
      if (latestId) lastSeenToolId.current = latestId;
    }
    try {
      await fetch("/api/tour/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, legId: leg.id }),
      });
      qc.invalidateQueries({ queryKey: ["session", sessionId] });
    } catch (e) { console.error(e); }
  }, [sessionId, leg, qc, session]);

  // Seed the focus to the country itself on first load. The initial map view
  // and the country-stop camera fit share bounds, so no visible camera move.
  const seeded = React.useRef(false);
  React.useEffect(() => {
    if (!leg || seeded.current) return;
    seeded.current = true;
    userFocusLocation(leg.id);
  }, [leg, userFocusLocation]);

  // Keyboard: Space toggles the walkthrough play/pause. (←/→ belong to the
  // map's own panning + the dossier lightbox, so we don't grab them here.)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!focus) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === "TEXTAREA" || tgt.tagName === "INPUT" || tgt.isContentEditable)) return;
      if (e.key === " ") {
        e.preventDefault();
        setTourMode((m) => (m === "playing" ? "paused" : "playing"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus]);

  if (!trip) {
    return (
      <div className="flex h-full flex-col md:grid md:grid-cols-[23rem_minmax(0,1fr)_24rem] md:grid-rows-[auto_1fr]">
        <div className="flex items-center gap-2 overflow-hidden border-b border-line px-4 py-3 md:col-span-3 md:px-6">
          {[112, 88, 128, 88, 104].map((w, i) => (
            <Skeleton key={i} className="h-11 shrink-0" style={{ width: w }} />
          ))}
        </div>
        <div className="hidden min-h-0 flex-col gap-3 p-4 md:flex">
          <Skeleton className="aspect-[16/10] w-full" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-16 w-full" />
        </div>
        <div className="relative min-h-[16rem] border-line md:min-h-0 md:border-x">
          <RadarLoader overlay label="Loading leg…" />
        </div>
        <div className="hidden min-h-0 flex-col gap-3 p-4 md:flex">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="ml-auto h-14 w-3/4" />
          <Skeleton className="h-20 w-4/5" />
        </div>
      </div>
    );
  }
  if (!leg) {
    return (
      <div className="flex h-full items-center justify-center text-accent-red font-mono text-xs uppercase tracking-[.16em]">
        leg not found · <Link href="/map" className="ml-2 underline">back to map</Link>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col md:grid md:grid-cols-[23rem_minmax(0,1fr)_24rem] md:grid-rows-[auto_1fr]">
      {/* ── Storyboard (spans all three columns) ─────────────────────── */}
      <div className="border-b border-line bg-bg-raised/30 md:col-span-3">
        <LegStoryboard
          leg={leg}
          cities={children}
          edges={trip.edges}
          activeId={activeStop?.locationId ?? null}
          onJump={onJumpStop}
          onReorder={onReorderCities}
          onSelectEdge={setSelectedEdgeId}
        />
      </div>

      {/* ── LEFT: docked dossier ─────────────────────────────────────── */}
      <aside className="h-[68vh] min-h-0 overflow-hidden border-b border-line md:h-auto md:border-b-0 md:border-r">
        <Dossier
          focus={focus}
          picks={legPicks}
          onSelectSpot={handleSelectSpot}
          onSaveSpot={onSaveSpot}
          onRequestRiskBrief={onRequestRiskBrief}
          onFindActivities={onFindActivities}
          onPromotePick={onPromotePick}
          findingActivities={findingActivities}
          tourMode={tourMode}
          voiceMode={voiceMode}
          setVoiceMode={setVoiceMode}
          activeSlide={activeSlide}
          setActiveSlide={setActiveSlide}
        />
      </aside>

      {/* ── CENTER: live map ─────────────────────────────────────────── */}
      <div className="relative h-[52vh] min-h-0 overflow-hidden border-line md:h-auto">
        <div className="pointer-events-none absolute left-0 right-0 top-0 z-30 flex items-center justify-between gap-2 px-3 py-3 md:px-4">
          <Button asChild variant="overlay" className="pointer-events-auto">
            <Link href="/map">
              <ArrowLeft className="h-3 w-3" /> map
            </Link>
          </Button>
          <div className="pointer-events-auto flex items-center gap-2">
            <Button
              variant="overlay"
              onClick={() => setPhotoWallOpen(true)}
              title="Photo wall — every photo across this leg"
            >
              <ImageIcon className="h-3 w-3" /> wall
            </Button>
            <MapStyleSwitcher value={mapStyleKey} onChange={setMapStyleKey} />
            <Button
              onClick={startWalkthrough}
              disabled={!sessionId}
              title="Compass narrates city-by-city, animating the map as it goes"
              className="border-accent-cyan bg-accent-cyan text-bg-base shadow-glow-cyan hover:bg-accent-cyan/90 hover:text-bg-base"
            >
              <Play className="h-3.5 w-3.5" /> Walk me through
            </Button>
          </div>
        </div>

        <LegMap
          leg={leg}
          locations={trip.locations}
          edges={trip.edges}
          activeStop={activeStop}
          subFocus={subFocus}
          flashEdgeId={flashEdgeId}
          transit={transit}
          mapStyleKey={mapStyleKey}
          onSelectLocation={(id) => userFocusLocation(id)}
          onSelectEdge={setSelectedEdgeId}
          onTransitAborted={onTransitAborted}
        />

        {/* Transit detail — flight numbers, times, refs. Opened by clicking a
            line on the map or a segment chip in the storyboard. */}
        <AnimatePresence>
          {selectedEdgeId && (
            <EdgePanel
              key={selectedEdgeId}
              id={selectedEdgeId}
              onClose={() => setSelectedEdgeId(null)}
              locations={trip.locations}
              className="z-40"
            />
          )}
        </AnimatePresence>

        <InsightToasts locationId={legId} />

        <PhotoWall
          legId={legId}
          open={photoWallOpen}
          onClose={() => setPhotoWallOpen(false)}
          onPhotoClick={(p) => {
            setPhotoWallOpen(false);
            userFocusLocation(p.locationId);
            setTimeout(() => {
              setSubFocus({ lat: p.lat, lng: p.lng, zoom: 13.5, name: p.name });
            }, 600);
          }}
        />
      </div>

      {/* ── RIGHT: live Compass chat ─────────────────────────────────── */}
      <div className="flex h-[78vh] min-h-0 flex-col border-t border-line md:h-auto md:border-l md:border-t-0">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
          <Compass className="h-3.5 w-3.5 text-accent-violet" />
          <p className="font-mono text-[11px] uppercase tracking-[.14em] text-text-muted">
            compass · {leg.name} thread
          </p>
        </div>
        {sessionError ? (
          <div className="flex-1 p-6 text-xs text-accent-red">{sessionError}</div>
        ) : sessionId ? (
          <ChatPanel sessionId={sessionId} />
        ) : (
          <div className="relative flex-1">
            <RadarLoader size="sm" label="spinning up thread…" className="absolute inset-0" />
          </div>
        )}
      </div>
    </div>
  );
}
