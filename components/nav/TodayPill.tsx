"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, MapPin, Plane } from "lucide-react";
import { cn } from "@/lib/utils";

interface TripData {
  trip: { id: string; name: string };
  locations: Array<{
    id: string;
    name: string;
    parentId: string | null;
    status: string;
    arrivalDate: string | null;
    departureDate: string | null;
  }>;
}

const DAY_MS = 86_400_000;

// Single-line "where am I right now" pill in the TabBar — the app's
// heartbeat. Neutral far out, amber under 21 days, red (with a pulsing
// ring) in the last week. Click → /today.
export function TodayPill() {
  const { data: trip } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const todayUtc = React.useMemo(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }, []);

  const { whereLine, icon: Icon, daysToLaunch } = React.useMemo(() => {
    if (!trip) return { whereLine: "loading…", icon: CalendarDays, daysToLaunch: null as number | null };

    const tops = trip.locations.filter((l) => l.status !== "DROPPED" && !l.parentId);

    const starts = tops
      .map((l) => (l.arrivalDate ? new Date(l.arrivalDate).getTime() : null))
      .filter((t): t is number => t != null);
    const tripStartMs = starts.length ? Math.min(...starts) : null;
    const ends = tops
      .map((l) => (l.departureDate ? new Date(l.departureDate).getTime() : null))
      .filter((t): t is number => t != null);
    const tripEndMs = ends.length ? Math.max(...ends) : null;

    // On the trip: today falls inside a top-level leg.
    const here = tops.find((l) => {
      if (!l.arrivalDate || !l.departureDate) return false;
      const a = new Date(l.arrivalDate).getTime();
      const b = new Date(l.departureDate).getTime();
      return todayUtc.getTime() >= a && todayUtc.getTime() < b;
    });
    if (here) return { whereLine: here.name, icon: MapPin, daysToLaunch: null };

    // Pre-trip countdown — floor of the real clock, matching the home
    // deck's launch counter (T-18d means 18 full days remain).
    if (tripStartMs && Date.now() < tripStartMs) {
      const days = Math.floor((tripStartMs - Date.now()) / DAY_MS);
      const nextLeg = tops.find(
        (l) => l.arrivalDate && new Date(l.arrivalDate).getTime() === tripStartMs
      );
      return { whereLine: `T-${days}d to ${nextLeg?.name || "trip"}`, icon: Plane, daysToLaunch: days };
    }

    // Post-trip.
    if (tripEndMs && todayUtc.getTime() >= tripEndMs) {
      return { whereLine: "trip complete", icon: CalendarDays, daysToLaunch: null };
    }

    // No dates yet or in a gap between legs.
    return { whereLine: "no leg today", icon: CalendarDays, daysToLaunch: null };
  }, [trip, todayUtc]);

  // Urgency tone: red inside a week, amber inside three. Everything else
  // stays quiet — the countdown only heats up as launch approaches.
  const tone: "red" | "amber" | "none" =
    daysToLaunch != null && daysToLaunch <= 7 ? "red"
    : daysToLaunch != null && daysToLaunch < 21 ? "amber"
    : "none";

  return (
    <Link
      href="/today"
      title="Open today's deep-dive page"
      className={cn(
        "relative hidden items-center gap-1.5 rounded-md border px-2 py-1 backdrop-blur-sm transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cyan/40 sm:flex",
        tone === "red"
          ? "border-accent-red/40 bg-accent-red/10 hover:bg-accent-red/20"
          : tone === "amber"
            ? "border-accent-amber/40 bg-accent-amber/5 hover:bg-accent-amber/10"
            : "border-line bg-bg-raised/85 hover:border-line-strong hover:bg-bg-hover",
      )}
    >
      {/* Last-week heartbeat — a pulsing hairline ring. */}
      {tone === "red" && (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-px animate-pulseSoft rounded-md border-[1.5px] border-accent-red/60"
        />
      )}
      <Icon
        className={cn(
          "h-3 w-3",
          tone === "red" ? "text-accent-red" : tone === "amber" ? "text-accent-amber" : "text-accent-ice",
        )}
      />
      <span
        className={cn(
          "text-label max-w-[160px] truncate",
          tone === "red" ? "text-accent-red" : tone === "amber" ? "text-accent-amber" : "text-text",
        )}
      >
        {whereLine}
      </span>
    </Link>
  );
}
