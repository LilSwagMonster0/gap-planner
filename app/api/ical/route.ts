import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { deriveEvents, type RawLocation, type RawEdge, type RawTask } from "@/lib/calendar-events";

// Generate an iCalendar (.ics) file with every stay, transit, and task.
// Importable into Apple Calendar, Google Calendar, Outlook, etc.
//
// Format: RFC 5545. Hand-rolled to avoid a dep — the spec is simple enough.
export const runtime = "nodejs";

function pad(n: number): string {
  return n.toString().padStart(2, "0");
}
function icsDate(d: Date): string {
  // YYYYMMDD (whole-day events use this form, no time component).
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}
function icsDateTime(d: Date): string {
  return `${icsDate(d)}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}
function escape(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r/g, "\\n")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function fold(line: string): string {
  // RFC 5545: lines longer than 75 octets must be wrapped with CRLF + space.
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  let s = line;
  while (s.length > 75) {
    chunks.push(s.slice(0, 75));
    s = s.slice(75);
  }
  chunks.push(s);
  return chunks.join("\r\n ");
}

export async function GET() {
  const trip = await getActiveTrip();

  const [locations, edges, tasks] = await Promise.all([
    prisma.location.findMany({ where: { tripId: trip.id, status: { not: "DROPPED" } } }),
    prisma.edge.findMany({ where: { tripId: trip.id } }),
    prisma.task.findMany({ where: { tripId: trip.id, status: { in: ["TODO", "DOING", "BLOCKED"] } } }),
  ]);

  const events = deriveEvents({
    locations: locations.map((l): RawLocation => ({
      id: l.id, name: l.name, parentId: l.parentId, status: l.status, countryCode: l.countryCode,
      arrivalDate: l.arrivalDate?.toISOString() ?? null, departureDate: l.departureDate?.toISOString() ?? null,
      lat: l.lat, lng: l.lng, orderIndex: l.orderIndex,
    })),
    edges: edges.map((e): RawEdge => ({
      id: e.id, fromLocationId: e.fromLocationId, toLocationId: e.toLocationId,
      modes: e.modes, preferredMode: e.preferredMode, bookingStatus: e.bookingStatus,
    })),
    tasks: tasks.map((t): RawTask => ({
      id: t.id, title: t.title, category: t.category, priority: t.priority, status: t.status,
      dueDate: t.dueDate?.toISOString() ?? null, locationId: t.locationId,
      costEstimateUsd: (t as any).costEstimateUsd ?? null,
    })),
  });

  const stamp = icsDateTime(new Date());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//gap_planner//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escape(trip.name)}`,
    "X-WR-TIMEZONE:UTC",
  ];

  for (const e of events) {
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${e.kind}-${e.id}@gap-planner`);
    lines.push(`DTSTAMP:${stamp}`);
    if (e.kind === "stay") {
      lines.push(`SUMMARY:${escape(`${e.isCountry ? "🌍" : "📍"} ${e.title}`)}`);
      lines.push(`DTSTART;VALUE=DATE:${icsDate(e.start)}`);
      lines.push(`DTEND;VALUE=DATE:${icsDate(e.end)}`);
      lines.push(`CATEGORIES:${e.isCountry ? "Trip Leg" : "City"}`);
      lines.push(`STATUS:${e.status === "BOOKED" ? "CONFIRMED" : "TENTATIVE"}`);
      lines.push(`DESCRIPTION:${escape(`${e.countryCode} · status ${e.status}`)}`);
    } else if (e.kind === "transit") {
      const icon = e.mode === "flight" ? "✈️" : e.mode === "bus" ? "🚌" : e.mode === "train" ? "🚆" : e.mode === "ferry" ? "⛴" : e.mode === "drive" ? "🚗" : "🛣";
      lines.push(`SUMMARY:${escape(`${icon} ${e.from} → ${e.to}`)}`);
      lines.push(`DTSTART;VALUE=DATE:${icsDate(e.date)}`);
      const next = new Date(e.date.getTime() + 86_400_000);
      lines.push(`DTEND;VALUE=DATE:${icsDate(next)}`);
      lines.push(`CATEGORIES:Transit`);
      lines.push(`STATUS:${e.bookingStatus === "BOOKED" ? "CONFIRMED" : "TENTATIVE"}`);
      const desc: string[] = [`Mode: ${e.mode}`];
      if (e.cost != null) desc.push(`~$${e.cost}`);
      if (e.durationHrs != null) desc.push(`${e.durationHrs}h`);
      lines.push(`DESCRIPTION:${escape(desc.join(" · "))}`);
    } else {
      lines.push(`SUMMARY:${escape(`✅ [${e.priority}] ${e.title}`)}`);
      lines.push(`DTSTART;VALUE=DATE:${icsDate(e.date)}`);
      const next = new Date(e.date.getTime() + 86_400_000);
      lines.push(`DTEND;VALUE=DATE:${icsDate(next)}`);
      lines.push(`CATEGORIES:Task ${e.category}`);
      // STATUS:NEEDS-ACTION is only valid on VTODO; for VEVENT use TENTATIVE.
      lines.push(`STATUS:TENTATIVE`);
      const desc: string[] = [`${e.category} task · priority ${e.priority}`];
      if (e.locationName) desc.push(`@ ${e.locationName}`);
      if (e.cost != null) desc.push(`~$${e.cost}`);
      lines.push(`DESCRIPTION:${escape(desc.join(" · "))}`);
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  const ics = lines.map(fold).join("\r\n") + "\r\n";

  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${(trip.name || "gap-year").replace(/[^\w-]/g, "_")}.ics"`,
    },
  });
}
