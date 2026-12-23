"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft, ChevronLeft, ChevronRight, MapPin, Plane, Bus, Train, Ship, Car, Footprints, ThumbsUp,
  Compass, Bed, AlertTriangle, ShieldCheck, Phone, ArrowRight,
  Sparkles, Coins, CalendarDays, ExternalLink,
} from "lucide-react";
import {
  STATUS_COLOR, MODE_COLOR, MODE_FALLBACK, CATEGORY_ICON,
  type LocationStatus, type TaskCategory,
} from "@/lib/types";
import { Skeleton } from "@/components/ui/skeleton";
import {
  parseDayParam, eventsForDay, deriveEvents,
  type CalEvent, type RawLocation, type RawEdge, type RawTask,
} from "@/lib/calendar-events";
import { safeJSON, cn } from "@/lib/utils";

const MODE_ICON: Record<string, React.ElementType> = {
  flight: Plane, bus: Bus, train: Train, ferry: Ship, drive: Car, hitchhike: ThumbsUp, walk: Footprints,
};

// ISO-3166 alpha-2 → ISO-4217 currency code, scoped to the owner's gap year.
const CURRENCY_BY_COUNTRY: Record<string, string> = {
  BR: "BRL", AR: "ARS", CL: "CLP", PE: "PEN", BO: "BOB", CO: "COP", EC: "USD",
  MA: "MAD", EG: "EGP", TR: "TRY",
  TH: "THB", VN: "VND", KH: "USD", LA: "LAK", MY: "MYR", SG: "SGD", ID: "IDR", PH: "PHP",
  AU: "AUD", NZ: "NZD", JP: "JPY", KR: "KRW", TW: "TWD", CN: "CNY", IN: "INR", NP: "NPR",
  GR: "EUR", IT: "EUR", FR: "EUR", ES: "EUR", PT: "EUR", DE: "EUR", NL: "EUR", IE: "EUR",
  GB: "GBP", US: "USD", CA: "CAD", MX: "MXN", CR: "CRC", PA: "USD",
};

interface TripData {
  trip: { id: string; name: string; startDate: string; endDate: string };
  locations: RawLocation[];
  edges: RawEdge[];
}

interface RiskBriefShape {
  scams?: string[]; safeAreas?: string[]; avoidAreas?: string[];
  embassy?: { phone?: string | null; address?: string | null };
  emergency?: string | null;
  culturalNotes?: string[]; healthTips?: string[]; financialTips?: string[];
}

export function DayPageClient({ dateStr }: { dateStr: string }) {
  const router = useRouter();
  const date = React.useMemo(() => parseDayParam(dateStr)!, [dateStr]);
  const today = React.useMemo(() => {
    const d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }, []);

  const { data: trip } = useQuery<TripData>({
    queryKey: ["trip"],
    queryFn: async () => {
      const r = await fetch("/api/trip");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    staleTime: 30_000,
  });

  const { data: tasks } = useQuery<RawTask[]>({
    queryKey: ["tasks"],
    queryFn: async () => {
      const r = await fetch("/api/tasks");
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  });

  const allEvents = React.useMemo<CalEvent[]>(() => {
    if (!trip) return [];
    return deriveEvents({
      locations: trip.locations,
      edges: trip.edges,
      tasks: (tasks || []).filter((t) => t.dueDate),
    });
  }, [trip, tasks]);

  const dayEvents = React.useMemo(() => eventsForDay(allEvents, date), [allEvents, date]);

  // Trip window for empty-state classification + nav bounds.
  const tripWindow = React.useMemo(() => {
    const stays = allEvents.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay");
    if (stays.length === 0) return null;
    return {
      start: new Date(Math.min(...stays.map((s) => s.start.getTime()))),
      end: new Date(Math.max(...stays.map((s) => s.end.getTime()))),
    };
  }, [allEvents]);

  const stays = dayEvents.filter((e): e is Extract<CalEvent, { kind: "stay" }> => e.kind === "stay");
  const transits = dayEvents.filter((e): e is Extract<CalEvent, { kind: "transit" }> => e.kind === "transit");
  const dayTasks = dayEvents.filter((e): e is Extract<CalEvent, { kind: "task" }> => e.kind === "task");
  const country = stays.find((s) => s.isCountry);
  const cities = stays.filter((s) => !s.isCountry);

  // Fetch the country leg's full row for visa, weather, riskBrief, predictions.
  const countryLoc = country ? trip?.locations.find((l) => l.id === country.id) : null;
  const cityLocs = cities.map((c) => trip?.locations.find((l) => l.id === c.id)).filter(Boolean);

  // Currency for this country.
  const currencyCode = country ? CURRENCY_BY_COUNTRY[country.countryCode] : null;
  const { data: fx } = useQuery<{ rate: number; date: string } | null>({
    queryKey: ["fx", currencyCode],
    queryFn: async () => {
      if (!currencyCode || currencyCode === "USD") return null;
      const r = await fetch(`https://api.frankfurter.app/latest?from=USD&to=${currencyCode}`);
      if (!r.ok) return null;
      const j = await r.json();
      return { rate: j.rates?.[currencyCode], date: j.date };
    },
    enabled: !!currencyCode && currencyCode !== "USD",
    staleTime: 60 * 60 * 1000,
  });

  // Day classification for empty-state copy.
  const daysFromToday = Math.round((date.getTime() - today.getTime()) / 86_400_000);
  const dayClass: "preTrip" | "postTrip" | "stayDay" | "gapDay" | "transitDay" | "today" =
    daysFromToday === 0
      ? "today"
      : transits.length > 0 && stays.length === 0
        ? "transitDay"
        : country
          ? "stayDay"
          : tripWindow && date.getTime() < tripWindow.start.getTime()
            ? "preTrip"
            : tripWindow && date.getTime() >= tripWindow.end.getTime()
              ? "postTrip"
              : "gapDay";

  // Prev/Next day, bounded by trip window when possible.
  const navTo = (delta: number) => {
    const d = new Date(date.getTime() + delta * 86_400_000);
    const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    router.push(`/day/${k}`);
  };

  // Keyboard shortcuts.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) return;
      if (e.key === "[" || e.key === "ArrowLeft") navTo(-1);
      else if (e.key === "]" || e.key === "ArrowRight") navTo(1);
      else if (e.key === "Escape") router.back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, router]);

  // "Ask Compass" actions: actually SEND the prompt into the leg's Compass
  // thread, then open it — a button that says "ask" must ask. When there is
  // no leg thread to target, fall back to copying the prompt (and say so).
  const [askingLabel, setAskingLabel] = React.useState<string | null>(null);
  const askCompass = async (label: string, prompt: string) => {
    if (askingLabel) return;
    if (countryLoc) {
      setAskingLabel(label);
      try {
        const sess = await fetch(`/api/leg-session?legId=${encodeURIComponent(countryLoc.id)}`);
        if (sess.ok) {
          const { sessionId } = (await sess.json()) as { sessionId: string };
          const r = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId, message: prompt }),
          });
          if (r.ok) {
            // The response is an SSE stream for a listening client; the run
            // itself lives server-side. Release the body and go watch it.
            r.body?.cancel().catch(() => {});
            toast.success("Sent to Compass — opening the thread");
            router.push(`/leg/${countryLoc.id}`);
            return;
          }
        }
      } catch { /* fall through to clipboard */ }
      finally { setAskingLabel(null); }
    }
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(prompt).catch(() => {});
    }
    toast("Prompt copied — paste it into chat");
    router.push(countryLoc ? `/leg/${countryLoc.id}` : "/chat");
  };

  const fmtDate = date.toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });
  const dayOfTrip = tripWindow
    ? Math.max(0, Math.round((date.getTime() - tripWindow.start.getTime()) / 86_400_000)) + 1
    : null;
  const tripTotalDays = tripWindow
    ? Math.max(1, Math.round((tripWindow.end.getTime() - tripWindow.start.getTime()) / 86_400_000))
    : null;
  const inTrip = !!tripWindow && date.getTime() >= tripWindow.start.getTime() && date.getTime() < tripWindow.end.getTime();

  const countdownText =
    daysFromToday === 0 ? "today" :
    daysFromToday > 0 ? `T-${daysFromToday}d` :
    `${Math.abs(daysFromToday)}d ago`;

  // Skeleton while the trip loads — never flash "outside trip" / empty-day
  // states that aren't true yet.
  if (!trip) {
    return (
      <div className="h-full overflow-y-auto">
        <header className="sticky top-0 z-30 border-b border-line bg-bg-base/90 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 md:px-8">
            <Skeleton className="h-8 w-28" />
            <div className="flex flex-col items-center gap-1.5">
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-5 w-64" />
            </div>
            <Skeleton className="h-8 w-32" />
          </div>
        </header>
        <div className="mx-auto max-w-6xl px-4 py-6 md:px-8 md:py-8">
          <div className="grid gap-4 md:grid-cols-[1fr_22rem]">
            <div className="space-y-4">
              <Skeleton className="h-44 rounded-lg" />
              <Skeleton className="h-24 rounded-lg" />
              <Skeleton className="h-24 rounded-lg" />
            </div>
            <div className="space-y-3">
              <Skeleton className="h-28 rounded-lg" />
              <Skeleton className="h-40 rounded-lg" />
              <Skeleton className="h-36 rounded-lg" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-line bg-bg-base/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 md:px-8">
          <Link
            href="/calendar"
            className="inline-flex items-center gap-2 rounded-md border border-line bg-bg-raised/70 px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-[.14em] text-text-muted hover:bg-bg-raised hover:text-text"
          >
            <ArrowLeft className="h-3 w-3" /> calendar
          </Link>

          <div className="min-w-0 flex-1 text-center">
            <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">
              {country ? `${country.title} · ` : ""}{dayOfTrip && tripTotalDays ? `day ${dayOfTrip} / ${tripTotalDays}` : "outside trip"}
            </p>
            <p className="text-base text-text">{fmtDate}</p>
          </div>

          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "inline-block rounded-md px-2 py-0.5 font-mono text-[10px] uppercase tracking-[.14em]",
                daysFromToday === 0
                  ? "bg-accent-violet/20 text-accent-violet"
                  : daysFromToday > 0
                    ? "bg-accent-cyan/20 text-accent-cyan"
                    : "bg-line/40 text-text-dim",
              )}
            >
              {countdownText}
            </span>
            <button type="button" onClick={() => navTo(-1)} className="rounded-md border border-line bg-bg-raised/70 p-1.5 text-text-muted hover:text-text" title="Prev day ([)">
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => navTo(1)} className="rounded-md border border-line bg-bg-raised/70 p-1.5 text-text-muted hover:text-text" title="Next day (])">
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 py-6 md:px-8 md:py-8">
        {/* Empty-state hero — only when not a normal stay day */}
        {dayClass === "preTrip" && (
          <Banner tone="cyan" icon={CalendarDays} title="Before the trip">
            Trip starts {tripWindow!.start.toISOString().slice(0, 10)} — that's in {Math.round((tripWindow!.start.getTime() - date.getTime()) / 86_400_000)} day{Math.round((tripWindow!.start.getTime() - date.getTime()) / 86_400_000) === 1 ? "" : "s"} from this date.
          </Banner>
        )}
        {dayClass === "postTrip" && (
          <Banner tone="muted" icon={CalendarDays} title="After the trip">
            Trip ended {tripWindow!.end.toISOString().slice(0, 10)}. Use this view to look back at what happened.
          </Banner>
        )}
        {dayClass === "gapDay" && (
          <Banner tone="amber" icon={AlertTriangle} title="Unplanned day">
            You're inside the trip window but no leg covers this day. Ask Compass to fill it.
          </Banner>
        )}

        <div className="grid gap-4 md:grid-cols-[1fr_22rem]">
          {/* LEFT — main content */}
          <main className="space-y-4">
            {country && <CountryCard country={country} loc={countryLoc} />}

            {cities.length > 0 && (
              <Section title={`In ${cities.length === 1 ? "city" : "cities"}`}>
                <div className="grid gap-2 sm:grid-cols-2">
                  {cities.map((c) => {
                    const loc = cityLocs.find((l) => l!.id === c.id) || null;
                    return <CityCard key={c.id} city={c} loc={loc} />;
                  })}
                </div>
              </Section>
            )}

            {transits.length > 0 && (
              <Section title={`Transit · ${transits.length === 1 ? "1 leg" : `${transits.length} legs`}`}>
                <div className="space-y-2">
                  {transits.map((t) => <TransitCard key={t.id} t={t} />)}
                </div>
              </Section>
            )}

            {dayTasks.length > 0 && (
              <Section title={`Tasks due · ${dayTasks.length}`}>
                <div className="space-y-1.5">
                  {dayTasks.map((tk) => <TaskRow key={tk.id} t={tk} />)}
                </div>
              </Section>
            )}

            {country && countryLoc?.riskBrief && (
              <NeedToKnow loc={countryLoc} />
            )}

            {/* Empty-day CTA — only when literally nothing to render in main */}
            {country == null && transits.length === 0 && dayTasks.length === 0 && dayClass !== "preTrip" && dayClass !== "postTrip" && (
              <div className="rounded-lg border border-dashed border-line bg-bg-raised/30 p-6 text-center">
                <p className="text-sm text-text-muted">Nothing on this day yet.</p>
                <p className="mt-1 text-xs text-text-dim">Use the quick actions on the right to fill it.</p>
              </div>
            )}
          </main>

          {/* RIGHT rail */}
          <aside className="space-y-3">
            {fx && currencyCode && (
              <CurrencyCard usdToLocal={fx.rate} code={currencyCode} fxDate={fx.date} country={country?.title} />
            )}

            {currencyCode === "USD" && country && (
              <CurrencyCard usdToLocal={1} code="USD" fxDate={null} country={country.title} />
            )}

            <SpendCard countryLoc={countryLoc} transits={transits} tasks={dayTasks} />

            {countryLoc?.riskBrief && <EmergencyCard loc={countryLoc} />}

            <AskCompass
              askCompass={askCompass}
              askingLabel={askingLabel}
              country={country?.title}
              fmtDate={fmtDate}
              hasCountry={!!country}
            />
          </aside>
        </div>
      </div>
    </div>
  );
}

// ─── Sections ─────────────────────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <p className="mb-2 font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">{title}</p>
      {children}
    </section>
  );
}

function Banner({
  tone, icon: Icon, title, children,
}: {
  tone: "cyan" | "amber" | "muted";
  icon: React.ElementType;
  title: string;
  children: React.ReactNode;
}) {
  const colorClass = tone === "cyan"
    ? "border-accent-cyan/30 bg-accent-cyan/10 text-accent-cyan"
    : tone === "amber"
      ? "border-accent-amber/30 bg-accent-amber/10 text-accent-amber"
      : "border-line bg-bg-raised/40 text-text-muted";
  return (
    <div className={cn("mb-5 flex items-start gap-3 rounded-lg border p-4 text-sm", colorClass)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-mono text-[10px] uppercase tracking-[.18em]">{title}</p>
        <p className="mt-1 text-text">{children}</p>
      </div>
    </div>
  );
}

function CountryCard({
  country, loc,
}: {
  country: Extract<CalEvent, { kind: "stay" }>;
  loc: RawLocation | null | undefined;
}) {
  const color = STATUS_COLOR[country.status as LocationStatus];
  return (
    <Link
      href={`/leg/${country.id}`}
      className="group block overflow-hidden rounded-xl border border-line bg-bg-raised/40 p-5 transition-colors hover:border-line-strong"
      style={{ borderLeftWidth: 4, borderLeftColor: color }}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">in country</p>
          <h2 className="mt-1 text-2xl text-text">{country.title}</h2>
          <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">
            {country.countryCode} · {country.status}
          </p>
        </div>
        <ArrowRight className="h-4 w-4 text-text-dim opacity-0 transition-opacity group-hover:opacity-100" />
      </div>
      {loc && (
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(loc as any).visaNote && <Pill label="visa" value={(loc as any).visaNote} />}
          {(loc as any).weatherSummary && <Pill label="weather" value={(loc as any).weatherSummary} />}
          {typeof (loc as any).predictedLodgingUsdPerNight === "number" && (
            <Pill label="lodging/n" value={`$${Math.round((loc as any).predictedLodgingUsdPerNight)}`} />
          )}
          {typeof (loc as any).predictedDailyUsd === "number" && (
            <Pill label="daily" value={`$${Math.round((loc as any).predictedDailyUsd)}`} />
          )}
        </div>
      )}
    </Link>
  );
}

function CityCard({
  city, loc,
}: {
  city: Extract<CalEvent, { kind: "stay" }>;
  loc: RawLocation | null | undefined;
}) {
  const color = STATUS_COLOR[city.status as LocationStatus];
  return (
    <div className="rounded-lg border border-line bg-bg-raised/40 p-3" style={{ borderLeftWidth: 3, borderLeftColor: color }}>
      <div className="flex items-baseline justify-between">
        <p className="text-sm text-text">{city.title}</p>
        <span className="font-mono text-[10px] uppercase tracking-[.12em] text-text-dim">{city.status}</span>
      </div>
      {loc && (
        <div className="mt-2 flex flex-wrap gap-2 font-mono text-[10px] text-text-dim">
          {typeof (loc as any).predictedLodgingUsdPerNight === "number" && (
            <span>${Math.round((loc as any).predictedLodgingUsdPerNight)}/n</span>
          )}
          {typeof (loc as any).predictedDailyUsd === "number" && (
            <span>${Math.round((loc as any).predictedDailyUsd)}/d</span>
          )}
        </div>
      )}
    </div>
  );
}

function TransitCard({ t }: { t: Extract<CalEvent, { kind: "transit" }> }) {
  const Icon = MODE_ICON[t.mode] || Bus;
  const color = MODE_COLOR[t.mode as keyof typeof MODE_COLOR] || MODE_FALLBACK;
  return (
    <div className="rounded-lg border border-line bg-bg-raised/40 p-3.5">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-full" style={{ background: `${color}25` }}>
          <Icon className="h-3.5 w-3.5" style={{ color }} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-text flex items-center gap-2">
            <span className="truncate">{t.from}</span>
            <ArrowRight className="h-3 w-3 shrink-0 text-text-dim" />
            <span className="truncate">{t.to}</span>
          </p>
          <p className="font-mono text-[10px] uppercase tracking-[.14em]" style={{ color }}>
            {t.mode}{t.bookingStatus === "BOOKED" ? " · BOOKED" : " · " + t.bookingStatus}
          </p>
        </div>
        <div className="text-right font-mono text-xs tabular-nums text-text">
          {t.cost != null && <div>${t.cost}</div>}
          {t.durationHrs != null && <div className="text-text-dim text-[10px]">{t.durationHrs}h</div>}
        </div>
      </div>
    </div>
  );
}

function TaskRow({ t }: { t: Extract<CalEvent, { kind: "task" }> }) {
  return (
    <Link
      href="/tasks"
      className="group flex items-center gap-2 rounded-md border border-line/70 bg-bg-raised/40 px-3 py-2 hover:border-line-strong"
    >
      <span aria-hidden className="text-base">{CATEGORY_ICON[t.category as TaskCategory] || "•"}</span>
      <div className="flex-1 min-w-0">
        <p className="truncate text-sm text-text">{t.title}</p>
        <p className="font-mono text-[10px] uppercase tracking-[.12em] text-text-dim">
          {t.category} · {t.priority}{t.cost ? ` · $${t.cost}` : ""}
        </p>
      </div>
      <ExternalLink className="h-3 w-3 text-text-dim opacity-0 transition-opacity group-hover:opacity-100" />
    </Link>
  );
}

function Pill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line/60 bg-bg-base/40 px-2 py-1.5">
      <p className="font-mono text-[10px] uppercase tracking-[.08em] text-text-dim">{label}</p>
      <p className="mt-0.5 truncate text-xs text-text">{value}</p>
    </div>
  );
}

function NeedToKnow({ loc }: { loc: RawLocation }) {
  const brief = safeJSON<RiskBriefShape | null>((loc as any).riskBrief, null);
  if (!brief) return null;
  const items: Array<{ label: string; lines: string[] }> = [];
  if (brief.scams?.length) items.push({ label: "watch", lines: brief.scams.slice(0, 3) });
  if (brief.healthTips?.length) items.push({ label: "health", lines: brief.healthTips.slice(0, 2) });
  if (brief.financialTips?.length) items.push({ label: "money", lines: brief.financialTips.slice(0, 2) });
  if (brief.culturalNotes?.length) items.push({ label: "culture", lines: brief.culturalNotes.slice(0, 2) });
  if (items.length === 0) return null;
  return (
    <Section title="need to know">
      <div className="rounded-lg border border-line bg-bg-raised/40 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((it) => (
            <div key={it.label}>
              <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">{it.label}</p>
              <ul className="mt-1 space-y-0.5 text-xs text-text">
                {it.lines.map((l, i) => <li key={i}>· {l}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}

function CurrencyCard({
  usdToLocal, code, fxDate, country,
}: {
  usdToLocal: number; code: string; fxDate: string | null; country: string | undefined;
}) {
  return (
    <div className="rounded-lg border border-line bg-bg-raised/50 p-4">
      <div className="flex items-center gap-1.5">
        <Coins className="h-3 w-3 text-accent-cyan" />
        <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">currency</p>
      </div>
      <p className="mt-1.5 text-sm text-text">
        $1 = <span className="font-mono tabular-nums">{usdToLocal.toLocaleString(undefined, { maximumFractionDigits: 4 })}</span> {code}
      </p>
      <p className="mt-0.5 font-mono text-[10px] tracking-[.12em] text-text-dim">
        {country ? `${country} · ` : ""}{fxDate ? `as of ${fxDate}` : "fixed parity"}
      </p>
    </div>
  );
}

function SpendCard({
  countryLoc, transits, tasks,
}: {
  countryLoc: RawLocation | null | undefined;
  transits: Array<Extract<CalEvent, { kind: "transit" }>>;
  tasks: Array<Extract<CalEvent, { kind: "task" }>>;
}) {
  const transitTotal = transits.reduce((acc, t) => acc + (t.cost || 0), 0);
  const taskTotal = tasks.reduce((acc, t) => acc + (t.cost || 0), 0);
  const lodging = (countryLoc as any)?.predictedLodgingUsdPerNight as number | null | undefined;
  const daily = (countryLoc as any)?.predictedDailyUsd as number | null | undefined;
  const dayPrediction = (lodging ?? 0) + (daily ?? 0);
  const oneOffTotal = transitTotal + taskTotal;
  const grand = dayPrediction + oneOffTotal;
  return (
    <div className="rounded-lg border border-line bg-bg-raised/50 p-4">
      <div className="flex items-center gap-1.5">
        <Sparkles className="h-3 w-3 text-accent-cyan" />
        <p className="font-mono text-[10px] uppercase tracking-[.18em] text-text-dim">today's spend (predicted)</p>
      </div>
      <p className="mt-1.5 text-2xl font-mono tabular-nums text-text">${Math.round(grand).toLocaleString()}</p>
      <ul className="mt-2 space-y-0.5 font-mono text-[11px] tabular-nums">
        {lodging != null && <li className="flex justify-between text-text-muted"><span>lodging</span><span>${Math.round(lodging)}</span></li>}
        {daily != null && <li className="flex justify-between text-text-muted"><span>daily</span><span>${Math.round(daily)}</span></li>}
        {transitTotal > 0 && <li className="flex justify-between text-text-muted"><span>transit</span><span>${Math.round(transitTotal)}</span></li>}
        {taskTotal > 0 && <li className="flex justify-between text-text-muted"><span>fees</span><span>${Math.round(taskTotal)}</span></li>}
      </ul>
      <Link href="/budget" className="mt-2 inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[.14em] text-accent-cyan hover:underline">
        full budget <ArrowRight className="h-2.5 w-2.5" />
      </Link>
    </div>
  );
}

function EmergencyCard({ loc }: { loc: RawLocation }) {
  const brief = safeJSON<RiskBriefShape | null>((loc as any).riskBrief, null);
  if (!brief) return null;
  if (!brief.emergency && !brief.embassy?.phone) return null;
  return (
    <div className="rounded-lg border border-accent-red/30 bg-accent-red/5 p-4">
      <div className="flex items-center gap-1.5">
        <ShieldCheck className="h-3 w-3 text-accent-red" />
        <p className="font-mono text-[10px] uppercase tracking-[.18em] text-accent-red">emergency</p>
      </div>
      <ul className="mt-2 space-y-1 text-xs text-text">
        {brief.emergency && (
          <li className="flex items-center gap-2"><Phone className="h-3 w-3 text-text-dim" /> Local: <span className="font-mono">{brief.emergency}</span></li>
        )}
        {brief.embassy?.phone && (
          <li className="flex items-center gap-2"><Phone className="h-3 w-3 text-text-dim" /> US Embassy: <span className="font-mono">{brief.embassy.phone}</span></li>
        )}
      </ul>
    </div>
  );
}

function AskCompass({
  askCompass, askingLabel, country, fmtDate, hasCountry,
}: {
  askCompass: (label: string, prompt: string) => void;
  askingLabel: string | null;
  country: string | undefined;
  fmtDate: string;
  hasCountry: boolean;
}) {
  const prompts: Array<{ icon: React.ElementType; label: string; prompt: string }> = [
    {
      icon: Compass, label: "Plan this day",
      prompt: hasCountry
        ? `Plan ${fmtDate} in ${country}. Anchor + 1 optional, anti-tourist-trap. 2-3 sentences max.`
        : `What should I be doing for ${fmtDate}? It's currently unplanned in my trip.`,
    },
    {
      icon: MapPin, label: "What's near me",
      prompt: hasCountry
        ? `What's worth seeing within 1km of where I'm staying in ${country} on ${fmtDate}? Prefer neighborhood-scale, not landmarks I've heard of.`
        : `Suggest a stop for ${fmtDate}. I'm between legs and have no plan.`,
    },
    {
      icon: Bed, label: "Lodging research",
      prompt: hasCountry
        ? `Research lodging for ${country} around ${fmtDate}. Use Scout — hostels/Workaway/Airbnb, 3 picks with $/night and links.`
        : `Suggest where to sleep ${fmtDate} given my surrounding legs.`,
    },
    {
      icon: AlertTriangle, label: "What am I forgetting",
      prompt: `For ${fmtDate}: what should I have prepped that I haven't? Look at my tasks, visa needs, vaccine timing, and any deadlines I'm missing.`,
    },
  ];
  return (
    <div className="rounded-lg border border-accent-violet/20 bg-accent-violet/5 p-4">
      <div className="flex items-center gap-1.5">
        <Compass className="h-3 w-3 text-accent-violet" />
        <p className="font-mono text-[10px] uppercase tracking-[.18em] text-accent-violet">ask compass</p>
      </div>
      <p className="mt-1 text-[11px] text-text-dim">
        {hasCountry
          ? `Sends the prompt into the ${country} thread and opens it.`
          : "Copies the prompt and opens the global chat."}
      </p>
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        {prompts.map((p) => {
          const busy = askingLabel === p.label;
          return (
            <button
              key={p.label}
              type="button"
              disabled={askingLabel != null}
              onClick={() => askCompass(p.label, p.prompt)}
              className="flex items-center gap-1.5 rounded-md border border-line bg-bg-raised/50 px-2 py-1.5 text-left text-[11px] text-text transition-colors duration-fast hover:border-line-strong hover:bg-bg-raised disabled:pointer-events-none disabled:opacity-60"
            >
              <p.icon className={cn("h-3 w-3 shrink-0 text-accent-violet", busy && "animate-pulse")} />
              <span className="truncate">{busy ? "sending…" : p.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
