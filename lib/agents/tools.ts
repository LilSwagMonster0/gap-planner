// Tool definitions exposed to Compass + their server-side handlers.
// Compass is the only agent with mutate access to the trip plan.

import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";
import { resequenceSiblingsByDate } from "@/lib/date-order";
import { LocationStatus, EdgeStatus, TaskCategory, Priority, TaskStatus } from "@/lib/types";
import { runScout, runScoutStream, type ScoutEvent } from "./scout";
import { runSky, runSkyStream, type SkyEvent } from "./sky";
import { queryFlightSchedule } from "./aerodatabox";
import { emailOwner } from "./email-bridge";
import { searchGmail, getGmailMessage } from "./gmail";
import { readMemory, writeMemory } from "./memory";
import type Anthropic from "@anthropic-ai/sdk";

// Sub-event yielded back through Compass → chat UI when a sub-agent runs.
export interface SubAgentEvent {
  agent: "scout" | "sky";
  event: ScoutEvent | SkyEvent;
}

export type ToolStreamEvent =
  | { type: "sub"; agent: "scout" | "sky"; event: ScoutEvent | SkyEvent }
  | { type: "result"; result: unknown; sideEffect?: { kind: "location" | "edge" | "task"; id?: string } };

export const COMPASS_TOOLS: Anthropic.Tool[] = [
  {
    name: "get_plan_summary",
    description: "DO NOT CALL THIS unless absolutely necessary. The current plan is ALREADY auto-loaded into the start of every turn under '[CURRENT PLAN — auto-loaded each turn]' — including all legs, sub-cities with ids, edges with prices, open tasks, the budget snapshot, and conflicts. The auto-loaded view is regenerated FRESH from the database each turn, so it's always current. Only call this tool if you genuinely need a raw structured JSON dump (which the auto-loaded text doesn't provide), e.g. if you need to programmatically parse it. For anything else: read the auto-loaded view and act.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "add_location",
    description: "Add a new pin to the map. If lat/lng are missing, the system will geocode by name.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        country_code: { type: "string", description: "ISO-3166-1 alpha-2 (BR, AR, MA, EG, AU, JP, TH, NZ, ID)" },
        lat: { type: "number" }, lng: { type: "number" },
        arrival_date: { type: "string", description: "YYYY-MM-DD" },
        departure_date: { type: "string", description: "YYYY-MM-DD" },
        parent_id: { type: "string", description: "If this is a sub-location, the parent location id" },
        description: { type: "string" },
      },
      required: ["name", "country_code"],
    },
  },
  {
    name: "update_location",
    description: "Update fields on an existing location (dates, status, description, deep info, budget predictions/actuals).",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        arrival_date: { type: "string" },
        departure_date: { type: "string" },
        status: { type: "string", enum: [...LocationStatus] },
        description: { type: "string" },
        visa_note: { type: "string" },
        weather_summary: { type: "string" },
        food_cost_note: { type: "string" },
        // Budget — predictions feed Full Predict; actuals feed Known.
        predicted_lodging_usd_per_night: { type: "number", description: "Estimated lodging $/night for this leg or city" },
        predicted_daily_usd: { type: "number", description: "Estimated food + activities $/day for this leg or city" },
        actual_lodging_usd: { type: "number", description: "Total $ already spent on lodging in this leg" },
        actual_daily_usd: { type: "number", description: "Total $ already spent on dailies in this leg" },
      },
      required: ["id"],
    },
  },
  {
    name: "remove_location",
    description: "Soft-drop a location (status → DROPPED, history preserved).",
    input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "reorder_locations",
    description: "Reorder top-level locations chronologically. Pass the new ordered list of ids.",
    input_schema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
    },
  },
  {
    name: "add_edge",
    description: "Add a transit edge between two locations.",
    input_schema: {
      type: "object",
      properties: {
        from_location_id: { type: "string" },
        to_location_id: { type: "string" },
        modes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              mode: { type: "string", enum: ["flight", "bus", "train", "hitchhike", "ferry", "drive", "walk"] },
              duration_hrs: { type: "number" },
              cost_usd: { type: "number" },
              notes: { type: "string" },
              segments: {
                type: "array",
                description:
                  "Each physical hop, in order. Direct flight = 1 segment; a self-connect = 2+. ONLY from a confirmation email, a Sky offer, or query_flight_schedule — never reconstructed from memory. This is what renders when the owner clicks the line on the map.",
                items: {
                  type: "object",
                  properties: {
                    carrier: { type: "string", description: "Azul, GOL, LATAM…" },
                    flight_number: { type: "string", description: "AD4445, G31879 — or a bus/train service number" },
                    from_code: { type: "string", description: "IATA/station code, e.g. STM" },
                    from_name: { type: "string" },
                    to_code: { type: "string" },
                    to_name: { type: "string" },
                    depart_time: { type: "string", description: "Local time as printed, e.g. '04:05 Aug 23'" },
                    arrive_time: { type: "string" },
                    duration_hrs: { type: "number" },
                    notes: { type: "string", description: "carry-on only, 12kg, terminal, layover length" },
                  },
                },
              },
              confirmation: { type: "string", description: "Booking ref / PNR, e.g. ABC123" },
              ticket_number: { type: "string", description: "E-ticket number" },
              booked_via: { type: "string", description: "Budgetair, Booking.com, direct…" },
            },
            required: ["mode"],
          },
        },
        preferred_mode: { type: "string" },
      },
      required: ["from_location_id", "to_location_id", "modes"],
    },
  },
  {
    name: "update_edge",
    description:
      "Update an edge's preferred mode, booking status, actual booked cost, or its transit options (pass `modes` to replace them — use this to attach flight numbers and departure times to an edge that already exists).",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        booking_status: { type: "string", enum: [...EdgeStatus] },
        preferred_mode: { type: "string" },
        booked_cost_usd: { type: "number", description: "Actual price paid once booked (Known-mode)" },
        modes: {
          type: "array",
          description: "Replaces the edge's transit options wholesale. Same shape as add_edge's modes, including segments/confirmation.",
          items: { type: "object" },
        },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_edge",
    description: "Permanently remove a transit edge between two locations. Use when an edge is wrong/stale (e.g. flights left over from a re-routed itinerary).",
    input_schema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "add_task",
    description: "Create a task for the user (visa application, flight to buy, hostel research, vaccine, etc.). Include cost_estimate_usd for fee-bearing tasks (visas, vaccines, gear) so the budget reflects them.",
    input_schema: {
      type: "object",
      properties: {
        category: { type: "string", enum: [...TaskCategory] },
        title: { type: "string" },
        notes: { type: "string" },
        priority: { type: "string", enum: [...Priority] },
        location_id: { type: "string" },
        due_date: { type: "string", description: "YYYY-MM-DD" },
        cost_estimate_usd: { type: "number", description: "Estimated $ cost — visa fee, vaccine, gear price" },
      },
      required: ["category", "title"],
    },
  },
  {
    name: "save_pick",
    description: "Save a researched find as a Pick card on the Research tab, where the owner can review it and promote it to a task himself. Use this after query_scout surfaces concrete activities/stays with REAL URLs — never save a pick whose URL you didn't get from a tool result. ACTIVITY picks are hard-capped at 5 active per location and deduped by URL; a capped/duplicate save returns skipped:true, not an error. Saving an ACTIVITY pick also stamps that location's activity_scout freshness timestamp (48h cooldown between scouts per location).",
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["STAY", "TRANSIT", "FOOD", "ACTIVITY"] },
        title: { type: "string", description: "Concrete name — 'Lençóis day trip from Salvador', not 'fun tour'." },
        url: { type: "string", description: "Real URL from a tool result. Required." },
        location_id: { type: "string", description: "Location (leg or city) this pick belongs to. Strongly recommended — unpinned picks are hard to find." },
        summary: { type: "string", description: "1–2 sentence pitch." },
        photo_url: { type: "string", description: "Image URL when the source has one." },
        price_usd: { type: "number", description: "Price when known from the source. Never invented." },
        source: { type: "string", description: "Domain, e.g. 'getyourguide.com'." },
      },
      required: ["kind", "title", "url"],
    },
  },
  {
    name: "update_task",
    description: "Update a task's title/notes/priority/status/due date/cost.",
    input_schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        notes: { type: "string" },
        priority: { type: "string", enum: [...Priority] },
        status: { type: "string", enum: [...TaskStatus] },
        due_date: { type: "string" },
        cost_estimate_usd: { type: "number" },
        actual_cost_usd: { type: "number", description: "What was actually paid — flips Known-mode budget" },
      },
      required: ["id"],
    },
  },
  {
    name: "get_budget",
    description: "Return the current budget computation in one of three modes: 'known' (locked-in only), 'predict' (transit + fees for the whole trip), or 'full_predict' (predict + per-leg lodging + dailies). Use this to answer budget questions and to find missing predictions to fill.",
    input_schema: {
      type: "object",
      properties: { mode: { type: "string", enum: ["known", "predict", "full_predict"] } },
      required: ["mode"],
    },
  },
  {
    name: "set_trip_budget",
    description: "Update the user's overall trip budget target in USD. The Budget tab shows remaining vs. this number.",
    input_schema: {
      type: "object",
      properties: { budget_usd: { type: "number" } },
      required: ["budget_usd"],
    },
  },
  {
    name: "query_scout",
    description: "Delegate research to Scout (Sonnet, web-enabled). Use for visa rules, weather, hostels, Workaway leads, photos, currency, etc.",
    input_schema: {
      type: "object",
      properties: { question: { type: "string" }, scope: { type: "string" } },
      required: ["question"],
    },
  },
  {
    name: "query_sky",
    description: "Delegate flight pricing to Sky (Haiku) for flight prices between two locations. Pass stops/include_airlines/cabin_class when the user is specific. Returns ranked options or estimates.",
    input_schema: {
      type: "object",
      properties: {
        origin: { type: "string" },
        destination: { type: "string" },
        date_range: { type: "string", description: "free-text like '2026-10-01 to 2026-10-15'" },
        flexibility_days: { type: "number" },
        stops: { type: "integer", enum: [0, 1, 2], description: "0=any (default), 1=nonstop only, 2=≤1 stop" },
        include_airlines: { type: "array", items: { type: "string" }, description: "IATA airline codes to include, e.g. ['IB','BA']. Use when user names a carrier." },
        exclude_airlines: { type: "array", items: { type: "string" }, description: "IATA airline codes to exclude. Mutually exclusive with include_airlines." },
        cabin_class: { type: "string", enum: ["economy", "premium_economy", "business", "first"], description: "Cabin class. Defaults to economy." },
        origin_lat: { type: "number" }, origin_lng: { type: "number" },
        dest_lat: { type: "number" },   dest_lng: { type: "number" },
      },
      required: ["origin", "destination", "date_range"],
    },
  },
  {
    name: "query_flight_schedule",
    description: "Look up real schedule data (depart/arrive times, route, aircraft) for a specific flight number on a specific date. Use BEFORE naming any flight number's depart/arrive times in chat — otherwise you'll hallucinate.",
    input_schema: {
      type: "object",
      properties: {
        flight_number: { type: "string", description: "IATA-style flight number, e.g. 'IB6250'" },
        date: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["flight_number", "date"],
    },
  },
  {
    name: "email_cameron",
    description: "Send the owner an email. Use sparingly — for trip summaries, booking-link bundles, or items he asked you to email him. The recipient is always the owner; you only choose subject + body.",
    input_schema: {
      type: "object",
      properties: {
        subject: { type: "string", description: "Subject line, ≤120 chars" },
        body: { type: "string", description: "Plain-text body. Include actual URLs (not markdown links) — Gmail will render them." },
      },
      required: ["subject", "body"],
    },
  },
  {
    name: "search_gmail",
    description: "Search the owner's Gmail (read-only) using Gmail search syntax (e.g. 'from:workaway.info', 'subject:confirmation after:2026/07/01'). Returns up to max_results matches with id/from/subject/date/snippet — snippet only, NOT the full body. Zero results is a valid, successful answer, not an error. Call get_gmail_message with a result's id when the snippet isn't enough. If Gmail isn't connected, this returns a clear error telling the owner how to connect it — relay that plainly, don't treat it as a generic failure.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Gmail search syntax. Prefer targeted operators (from:, subject:, after:, before:) over broad keywords." },
        max_results: { type: "number", description: "Default 10, max 25." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_gmail_message",
    description: "Fetch the full plain-text body of one Gmail message by id (from a prior search_gmail result). Use when a snippet doesn't have what you need — confirmation numbers, full itinerary text, dates.",
    input_schema: {
      type: "object",
      properties: {
        message_id: { type: "string" },
      },
      required: ["message_id"],
    },
  },
  {
    name: "read_memory",
    description: "Read a value from the persistent memory store. Namespaces: 'user', 'trip', 'session:<id>'.",
    input_schema: {
      type: "object",
      properties: { namespace: { type: "string" }, key: { type: "string" } },
      required: ["namespace", "key"],
    },
  },
  {
    name: "write_memory",
    description: "Write a value to the persistent memory store. Use 'user' for lifetime preferences, 'trip' for trip facts, 'session:<id>' for ephemeral.",
    input_schema: {
      type: "object",
      properties: { namespace: { type: "string" }, key: { type: "string" }, value: {} },
      required: ["namespace", "key", "value"],
    },
  },
  {
    name: "list_tasks",
    description: "List tasks with their ids, so you can look up a task to update_task. The auto-loaded plan summary strips ids; use this when you need to mutate a specific task. Optional filters: category, status (default excludes DONE), location_id.",
    input_schema: {
      type: "object",
      properties: {
        category: { type: "string", enum: [...TaskCategory] },
        status: { type: "string", enum: [...TaskStatus] },
        location_id: { type: "string" },
        include_done: { type: "boolean", description: "Default false — DONE tasks excluded unless set true." },
      },
    },
  },
  {
    name: "validate_plan",
    description: "Check the plan for date overlaps, missing edges between consecutive legs, and obviously stale dates.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "push_insight",
    description: "Surface a small proactive insight to the owner as a dismissible toast on the deep-dive page (and in a future global notification surface). Use SPARINGLY — only when you've spotted something he should know that he wouldn't have noticed himself: visa deadlines approaching, vaccine timing windows, budget overruns, route inefficiencies, missing predictions blocking the budget, season mismatches, etc. Don't spam: at most 1–3 insights per turn. Don't restate the obvious. Don't push for things the owner just asked you to do.",
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["deadline", "gap", "tip", "warning", "budget", "route"] },
        severity: { type: "string", enum: ["low", "med", "high"], description: "Default 'med'. 'high' for time-critical (vaccine cutoffs, visa expiry); 'low' for nice-to-knows." },
        title: { type: "string", description: "Short headline (≤60 chars). E.g. 'Yellow Fever shot due in 47 days'." },
        body: { type: "string", description: "1–2 sentences explaining the why and what to do." },
        location_id: { type: "string", description: "Optional — pin this insight to a leg/city." },
        action: { type: "string", description: "Optional CTA verb phrase (≤24 chars). E.g. 'Schedule vaccine'." },
        action_url: { type: "string", description: "Optional in-app route. E.g. '/budget' or '/leg/<id>'." },
      },
      required: ["kind", "title", "body"],
    },
  },
  {
    name: "set_risk_brief",
    description: "Set or replace the Risk + Resilience brief on ANY location — country leg OR a sub-city. Country briefs hold country-wide context (national emergency number, embassy, broad scams). City briefs hold neighborhood-specific intel (\"Pelourinho fine by day, dodgy after dark\"). The same brief structure works at either level. Use Scout to research first, then call this with structured fields. Don't auto-create for every location; only when the owner asks for safety info, or when you're touring a location that doesn't have one and it would meaningfully help.",
    input_schema: {
      type: "object",
      properties: {
        location_id: { type: "string", description: "Any Location id — top-level country leg OR sub-city. Briefs are stored per-location, so a country and each of its cities can have distinct briefs." },
        scams: { type: "array", items: { type: "string" }, description: "Common scams to watch (taxi meter switcheroos, ATM skimming, fake police, etc.)" },
        safe_areas: { type: "array", items: { type: "string" }, description: "Neighborhoods or zones generally safe day+night" },
        avoid_areas: { type: "array", items: { type: "string" }, description: "Neighborhoods to skip or avoid after dark" },
        embassy_phone: { type: "string", description: "US embassy 24h emergency line for that country" },
        embassy_address: { type: "string", description: "Embassy street address" },
        emergency_number: { type: "string", description: "Local equivalent of 911" },
        cultural_notes: { type: "array", items: { type: "string" }, description: "Dress codes, gestures, religious sensitivities, dos/don'ts" },
        health_tips: { type: "array", items: { type: "string" }, description: "Tap water, food safety, mosquitoes, sun, altitude" },
        financial_tips: { type: "array", items: { type: "string" }, description: "Cash vs card, ATM tips, currency, bargaining norms" },
      },
      required: ["location_id"],
    },
  },
  // tour_focus is INTENTIONALLY NOT exposed to the LLM. Tours are 100%
  // server-driven via /api/tour/start and /api/tour/next, which bypass the
  // model entirely so order matches the storyboard exactly. The handler
  // remains in runCompassTool for backwards compatibility (unused) and
  // the buildTourFocus helper is invoked directly by the tour endpoints.
];

// Owner/member access control for the read_memory / write_memory tools.
// Owner (the owner) turns pass memberEmail=null and get unrestricted access —
// byte-identical to before. Member (co-pilot) turns may only touch their OWN
// data: this trip's shared "trip" bucket, their own chat session, and their
// own member:<email> bucket. Everything else — the owner's owner-private "user"
// memory, another member's bucket, or an explicit trip:<id>/session:<id> that
// isn't theirs — is refused with a typed message the model relays to the
// friend. Returns a denial string, or null when access is allowed.
// (memberEmail is already lowercased by the caller.)
/** Normalize a tool's `modes` input into the stored TransitOption shape.
 *
 *  The tool schema exposes snake_case (Anthropic convention); the stored JSON
 *  and every UI reader use camelCase. Mismatched keys used to silently zero
 *  out costs in the budget — so the translation lives in exactly one place,
 *  and it also carries the structured `segments` (flight numbers + times)
 *  that the map's transit panel renders.
 */
function normalizeModes(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(Boolean).map((m: any) => {
    const out: Record<string, unknown> = {
      mode: m.mode,
      durationHrs: m.duration_hrs ?? m.durationHrs,
      costUsd: m.cost_usd ?? m.costUsd,
      providerLink: m.provider_link ?? m.providerLink,
      notes: m.notes,
    };
    if (m.confirmation) out.confirmation = m.confirmation;
    if (m.ticket_number ?? m.ticketNumber) out.ticketNumber = m.ticket_number ?? m.ticketNumber;
    if (m.booked_via ?? m.bookedVia) out.bookedVia = m.booked_via ?? m.bookedVia;
    const segs = m.segments ?? m.legs;
    if (Array.isArray(segs) && segs.length > 0) {
      out.segments = segs.filter(Boolean).map((s: any) => ({
        carrier: s.carrier,
        flightNumber: s.flight_number ?? s.flightNumber,
        fromCode: s.from_code ?? s.fromCode,
        fromName: s.from_name ?? s.fromName,
        toCode: s.to_code ?? s.toCode,
        toName: s.to_name ?? s.toName,
        departTime: s.depart_time ?? s.departTime,
        arriveTime: s.arrive_time ?? s.arriveTime,
        durationHrs: s.duration_hrs ?? s.durationHrs,
        notes: s.notes,
      }));
    }
    return out;
  });
}

function memberMemoryDenial(
  namespace: string,
  sessionId: string,
  memberEmail: string | null,
): string | null {
  if (!memberEmail) return null; // owner — unrestricted
  const ns = (namespace ?? "").trim();
  const allowed =
    ns === "trip" ||                             // resolves to THEIR active trip
    ns === `session:${sessionId}` ||             // their own chat session
    ns.toLowerCase() === `member:${memberEmail}`; // their own per-person bucket
  if (allowed) return null;
  if (ns.toLowerCase() === "user") {
    return "That's the owner's owner-private memory — I can't share his personal preferences or constraints. I can work from this trip's shared plan and anything you've told me about yourself.";
  }
  return `I can't access the "${ns}" memory namespace. As a trip co-pilot you can only use this trip's shared notes ("trip"), your own session, and your own saved details ("member:${memberEmail}").`;
}

export async function runCompassTool(
  name: string, input: any, sessionId: string, memberEmail: string | null,
): Promise<{ result: unknown; sideEffect?: { kind: "location" | "edge" | "task"; id?: string } }> {
  switch (name) {
    case "get_plan_summary":
      return { result: await getPlanSummary() };

    case "add_location": {
      const trip = await getActiveTrip();
      let { lat, lng } = input;
      if (lat == null || lng == null) {
        const geo = await fetch(`http://127.0.0.1:7700/api/geocode?q=${encodeURIComponent(input.name)}`).catch(() => null);
        if (geo && geo.ok) {
          const arr = await geo.json();
          if (arr[0]) { lat = arr[0].lat; lng = arr[0].lng; }
        }
      }
      if (lat == null || lng == null) return { result: { error: "could not geocode; provide lat/lng" } };
      const max = await prisma.location.aggregate({
        where: { tripId: trip.id, parentId: input.parent_id ?? null },
        _max: { orderIndex: true },
      });
      const created = await prisma.location.create({
        data: {
          tripId: trip.id,
          name: input.name,
          countryCode: input.country_code.toUpperCase(),
          lat, lng,
          arrivalDate: input.arrival_date ? new Date(input.arrival_date) : null,
          departureDate: input.departure_date ? new Date(input.departure_date) : null,
          parentId: input.parent_id ?? null,
          status: "PLANNED",
          description: input.description ?? null,
          orderIndex: (max._max.orderIndex ?? -1) + 1,
        },
      });
      // A dated stop added late still belongs in date order on the storyboard.
      if (created.arrivalDate || created.departureDate) {
        await resequenceSiblingsByDate(trip.id, created.parentId);
      }
      return { result: created, sideEffect: { kind: "location", id: created.id } };
    }

    case "update_location": {
      const data: Record<string, unknown> = {};
      if (input.name) data.name = input.name;
      if (input.arrival_date) data.arrivalDate = new Date(input.arrival_date);
      if (input.departure_date) data.departureDate = new Date(input.departure_date);
      if (input.status) data.status = input.status;
      if (input.description !== undefined) data.description = input.description;
      if (input.visa_note !== undefined) data.visaNote = input.visa_note;
      if (input.weather_summary !== undefined) data.weatherSummary = input.weather_summary;
      if (input.food_cost_note !== undefined) data.foodCostNote = input.food_cost_note;
      if (input.predicted_lodging_usd_per_night !== undefined) data.predictedLodgingUsdPerNight = input.predicted_lodging_usd_per_night;
      if (input.predicted_daily_usd !== undefined) data.predictedDailyUsd = input.predicted_daily_usd;
      if (input.actual_lodging_usd !== undefined) data.actualLodgingUsd = input.actual_lodging_usd;
      if (input.actual_daily_usd !== undefined) data.actualDailyUsd = input.actual_daily_usd;
      if (!(await prisma.location.findUnique({ where: { id: input.id }, select: { id: true } }))) {
        return { result: { error: "location not found" } };
      }
      const updated = await prisma.location.update({ where: { id: input.id }, data });
      if (data.arrivalDate || data.departureDate) {
        await resequenceSiblingsByDate(updated.tripId, updated.parentId);
      }
      return { result: updated, sideEffect: { kind: "location", id: input.id } };
    }

    case "remove_location": {
      if (!(await prisma.location.findUnique({ where: { id: input.id }, select: { id: true } }))) {
        return { result: { error: "location not found" } };
      }
      const updated = await prisma.location.update({ where: { id: input.id }, data: { status: "DROPPED" } });
      return { result: updated, sideEffect: { kind: "location", id: input.id } };
    }

    case "reorder_locations": {
      // Just update orderIndex — DON'T touch parentId. This tool reorders
      // siblings (top-level legs OR cities within one country leg), so
      // forcing parentId=null would re-parent every sub-city to root.
      await prisma.$transaction(
        (input.ids as string[]).map((id, i) =>
          prisma.location.update({ where: { id }, data: { orderIndex: i } })
        )
      );
      return { result: { ok: true } };
    }

    case "add_edge": {
      const trip = await getActiveTrip();
      // Normalize input mode keys snake_case → camelCase. The TransitOption
      // type uses camelCase (costUsd / durationHrs / providerLink), the
      // tool input schema exposes snake_case (cost_usd / duration_hrs /
      // provider_link) per Anthropic convention. Mismatch caused budget
      // calculations to silently zero out the costs Compass added.
      const normalizedModes = normalizeModes(input.modes);
      const created = await prisma.edge.create({
        data: {
          tripId: trip.id,
          fromLocationId: input.from_location_id,
          toLocationId: input.to_location_id,
          modes: JSON.stringify(normalizedModes),
          preferredMode: input.preferred_mode,
          bookingStatus: "UNPLANNED",
        },
      });
      return { result: created, sideEffect: { kind: "edge", id: created.id } };
    }

    case "update_edge": {
      const data: Record<string, unknown> = {};
      if (input.booking_status) data.bookingStatus = input.booking_status;
      if (input.preferred_mode) data.preferredMode = input.preferred_mode;
      if (input.booked_cost_usd !== undefined) data.bookedCostUsd = input.booked_cost_usd;
      if (Array.isArray(input.modes)) data.modes = JSON.stringify(normalizeModes(input.modes));
      if (!(await prisma.edge.findUnique({ where: { id: input.id }, select: { id: true } }))) {
        return { result: { error: "edge not found" } };
      }
      const updated = await prisma.edge.update({ where: { id: input.id }, data });
      return { result: updated, sideEffect: { kind: "edge", id: input.id } };
    }

    case "delete_edge": {
      try {
        await prisma.edge.delete({ where: { id: input.id } });
        return { result: { ok: true, deleted: input.id }, sideEffect: { kind: "edge", id: input.id } };
      } catch (e) {
        return { result: { error: `delete failed: ${(e as Error).message}` } };
      }
    }

    case "add_task": {
      const trip = await getActiveTrip();
      // Dedupe: never re-add a task title that already exists for the same
      // location — INCLUDING DONE ones (done means the owner handled it).
      const normTitle = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, "");
      const scopeTasks = await prisma.task.findMany({
        where: { tripId: trip.id, locationId: input.location_id ?? null },
        select: { id: true, title: true, status: true },
      });
      const dupe = scopeTasks.find((t) => normTitle(t.title) === normTitle(input.title));
      if (dupe) {
        return {
          result: {
            deduped: true,
            existing_id: dupe.id,
            existing_status: dupe.status,
            note: `A task titled "${dupe.title}" already exists for this location (status ${dupe.status}). Not re-added — use update_task if it needs changes.`,
          },
        };
      }
      const created = await prisma.task.create({
        data: {
          tripId: trip.id,
          category: input.category,
          title: input.title,
          notes: input.notes ?? null,
          priority: input.priority ?? "P1",
          status: "TODO",
          locationId: input.location_id ?? null,
          dueDate: input.due_date ? new Date(input.due_date) : null,
          costEstimateUsd: input.cost_estimate_usd ?? null,
        },
      });
      return { result: created, sideEffect: { kind: "task", id: created.id } };
    }

    case "update_task": {
      const data: Record<string, unknown> = {};
      if (input.title) data.title = input.title;
      if (input.notes !== undefined) data.notes = input.notes;
      if (input.priority) data.priority = input.priority;
      if (input.status) data.status = input.status;
      if (input.due_date) data.dueDate = new Date(input.due_date);
      if (input.cost_estimate_usd !== undefined) data.costEstimateUsd = input.cost_estimate_usd;
      if (input.actual_cost_usd !== undefined) data.actualCostUsd = input.actual_cost_usd;
      if (!(await prisma.task.findUnique({ where: { id: input.id }, select: { id: true } }))) {
        return { result: { error: "task not found" } };
      }
      const updated = await prisma.task.update({ where: { id: input.id }, data });
      return { result: updated, sideEffect: { kind: "task", id: input.id } };
    }

    case "save_pick": {
      const trip = await getActiveTrip();
      const kind = String(input.kind || "").toUpperCase();
      if (!["STAY", "TRANSIT", "FOOD", "ACTIVITY"].includes(kind)) {
        return { result: { error: `kind must be STAY | TRANSIT | FOOD | ACTIVITY, got ${input.kind}` } };
      }
      if (!input.title || !input.url) {
        return { result: { error: "title and url are required" } };
      }
      const locationId: string | null = input.location_id ? String(input.location_id) : null;
      // URL dedupe within the same location scope.
      const dupe = await prisma.pick.findFirst({
        where: { tripId: trip.id, url: String(input.url), locationId, archived: false },
        select: { id: true, title: true },
      });
      if (dupe) {
        return { result: { skipped: true, reason: "duplicate url for this location", existing_id: dupe.id } };
      }
      // Hard cap: ~5 active ACTIVITY picks per location.
      if (kind === "ACTIVITY" && locationId) {
        const { ACTIVITY_PICK_CAP, markScouted } = await import("./activity-scout");
        const count = await prisma.pick.count({
          where: { tripId: trip.id, locationId, kind: "ACTIVITY", archived: false },
        });
        if (count >= ACTIVITY_PICK_CAP) {
          return {
            result: {
              skipped: true,
              reason: `cap reached — ${count}/${ACTIVITY_PICK_CAP} active ACTIVITY picks for this location. Tell the owner to archive/promote some on the Research tab first.`,
            },
          };
        }
        // Stamp scout freshness (48h cooldown per location).
        await markScouted(locationId);
      }
      const pick = await prisma.pick.create({
        data: {
          tripId: trip.id,
          locationId,
          kind,
          title: String(input.title).slice(0, 200),
          summary: input.summary ? String(input.summary).slice(0, 500) : null,
          url: String(input.url),
          photoUrl: input.photo_url ? String(input.photo_url) : null,
          priceUsd: input.price_usd != null ? Number(input.price_usd) : null,
          source: input.source ? String(input.source) : null,
          taskId: null,
        },
      });
      return { result: { id: pick.id, ok: true, note: "Saved to the Research tab. the owner promotes picks to tasks there himself." } };
    }

    case "get_budget": {
      const { computeBudget } = await import("@/lib/budget");
      const m = (input.mode as string) || "predict";
      const mode = m === "known" ? "known" : m === "full_predict" ? "full_predict" : "predict";
      return { result: await computeBudget(mode) };
    }

    case "set_trip_budget": {
      const trip = await getActiveTrip();
      const updated = await prisma.trip.update({
        where: { id: trip.id },
        data: { budgetUsd: input.budget_usd },
      });
      return { result: updated };
    }

    case "query_scout": {
      // Non-streaming wrapper for back-compat. Prefer runCompassToolStream.
      const out = await runScout(input.question, input.scope);
      return { result: out };
    }

    case "query_sky": {
      const out = await runSky({
        origin: input.origin,
        destination: input.destination,
        dateRange: input.date_range,
        flexibilityDays: input.flexibility_days,
        stops: input.stops,
        include_airlines: input.include_airlines,
        exclude_airlines: input.exclude_airlines,
        cabin_class: input.cabin_class,
        originLat: input.origin_lat, originLng: input.origin_lng,
        destLat: input.dest_lat, destLng: input.dest_lng,
      });
      return { result: out };
    }

    case "query_flight_schedule": {
      try {
        const out = await queryFlightSchedule({
          flight_number: input.flight_number,
          date: input.date,
        });
        return { result: out };
      } catch (e) {
        return { result: { error: `query_flight_schedule failed: ${(e as Error).message}` } };
      }
    }

    case "email_cameron": {
      try {
        const out = await emailOwner({
          subject: input.subject,
          body: input.body,
        });
        return { result: out };
      } catch (e) {
        return { result: { error: `email_cameron failed: ${(e as Error).message}`, ok: false } };
      }
    }

    case "search_gmail": {
      // Gmail is the owner's personal inbox — owner-only, same policy as his
      // owner-private memory. Co-pilot turns get a denial the model can relay.
      if (memberEmail) {
        return { result: { ok: false, denied: true, message: "Gmail access is owner-only — I can't search the owner's email on a co-pilot's behalf." } };
      }
      try {
        const out = await searchGmail(input.query, input.max_results);
        return { result: out };
      } catch (e) {
        return { result: { error: `search_gmail failed: ${(e as Error).message}`, ok: false } };
      }
    }

    case "get_gmail_message": {
      if (memberEmail) {
        return { result: { ok: false, denied: true, message: "Gmail access is owner-only — I can't read the owner's email on a co-pilot's behalf." } };
      }
      try {
        const out = await getGmailMessage(input.message_id);
        return { result: out };
      } catch (e) {
        return { result: { error: `get_gmail_message failed: ${(e as Error).message}`, ok: false } };
      }
    }

    case "read_memory": {
      const denial = memberMemoryDenial(input.namespace, sessionId, memberEmail);
      if (denial) return { result: { ok: false, denied: true, namespace: input.namespace, message: denial } };
      const v = await readMemory(input.namespace, input.key);
      return { result: { namespace: input.namespace, key: input.key, value: v } };
    }

    case "write_memory": {
      // Same guard as read: a member must not write into the owner's owner-private
      // "user" memory (or another member's bucket) either — that would corrupt
      // his prefs/constraints, a worse hole than the read leak.
      const denial = memberMemoryDenial(input.namespace, sessionId, memberEmail);
      if (denial) return { result: { ok: false, denied: true, namespace: input.namespace, message: denial } };
      await writeMemory(input.namespace, input.key, input.value);
      return { result: { ok: true } };
    }

    case "list_tasks": {
      const trip = await getActiveTrip();
      const where: Record<string, unknown> = { tripId: trip.id };
      if (input.category) where.category = input.category;
      if (input.location_id) where.locationId = input.location_id;
      if (input.status) {
        where.status = input.status;
      } else if (!input.include_done) {
        where.status = { not: "DONE" };
      }
      const tasks = await prisma.task.findMany({
        where,
        orderBy: [{ priority: "asc" }, { dueDate: "asc" }],
      });
      return {
        result: tasks.map((t) => ({
          id: t.id,
          category: t.category,
          title: t.title,
          status: t.status,
          priority: t.priority,
          location_id: t.locationId,
          due_date: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
          cost_estimate_usd: t.costEstimateUsd,
          actual_cost_usd: t.actualCostUsd,
        })),
      };
    }

    case "validate_plan": {
      return { result: await validatePlan() };
    }

    case "tour_focus": {
      const { buildTourFocus } = await import("@/lib/tour-focus-payload");
      const payload = await buildTourFocus(input.location_id, {
        narration: input.narration,
        zoom: input.zoom,
      });
      if ("error" in payload) return { result: payload };
      return { result: payload, sideEffect: { kind: "location", id: input.location_id } };
    }

    case "push_insight": {
      const trip = await getActiveTrip();
      // De-dup against active insights with the same kind+title — re-pushing
      // shouldn't multiply the toast.
      const existing = await prisma.insight.findFirst({
        where: { tripId: trip.id, dismissed: false, kind: input.kind, title: input.title },
      });
      if (existing) {
        const updated = await prisma.insight.update({
          where: { id: existing.id },
          data: {
            body: input.body,
            severity: input.severity ?? existing.severity,
            action: input.action ?? null,
            actionUrl: input.action_url ?? null,
            locationId: input.location_id ?? null,
          },
        });
        return { result: { id: updated.id, deduped: true } };
      }
      const created = await prisma.insight.create({
        data: {
          tripId: trip.id,
          locationId: input.location_id ?? null,
          kind: input.kind,
          severity: input.severity ?? "med",
          title: input.title,
          body: input.body,
          action: input.action ?? null,
          actionUrl: input.action_url ?? null,
        },
      });
      return { result: { id: created.id } };
    }

    case "set_risk_brief": {
      const brief = {
        scams: input.scams ?? [],
        safeAreas: input.safe_areas ?? [],
        avoidAreas: input.avoid_areas ?? [],
        embassy: {
          phone: input.embassy_phone ?? null,
          address: input.embassy_address ?? null,
        },
        emergency: input.emergency_number ?? null,
        culturalNotes: input.cultural_notes ?? [],
        healthTips: input.health_tips ?? [],
        financialTips: input.financial_tips ?? [],
        lastUpdated: new Date().toISOString(),
      };
      const updated = await prisma.location.update({
        where: { id: input.location_id },
        data: { riskBrief: JSON.stringify(brief) },
      });
      return { result: { id: updated.id, ok: true }, sideEffect: { kind: "location", id: updated.id } };
    }

    default:
      return { result: { error: `unknown tool ${name}` } };
  }
}

async function getPlanSummary(): Promise<unknown> {
  const trip = await getActiveTrip();
  const locations = await prisma.location.findMany({
    where: { tripId: trip.id },
    orderBy: [{ parentId: "asc" }, { orderIndex: "asc" }],
  });
  const edges = await prisma.edge.findMany({ where: { tripId: trip.id } });
  const tasks = await prisma.task.findMany({ where: { tripId: trip.id } });
  return {
    trip: { id: trip.id, name: trip.name, startDate: trip.startDate, endDate: trip.endDate, budgetUsd: trip.budgetUsd },
    legs: locations.filter((l) => !l.parentId).map((l) => ({
      id: l.id, name: l.name, country: l.countryCode, status: l.status,
      arrival: l.arrivalDate, departure: l.departureDate,
      sublocations: locations.filter((c) => c.parentId === l.id).map((c) => ({ id: c.id, name: c.name })),
    })),
    edges: edges.map((e) => ({
      id: e.id, from: e.fromLocationId, to: e.toLocationId,
      modes: (() => { try { return JSON.parse(e.modes || "[]"); } catch { return []; } })(),
      bookingStatus: e.bookingStatus,
    })),
    open_tasks: tasks.filter((t) => t.status !== "DONE").length,
  };
}

async function validatePlan(): Promise<unknown> {
  const trip = await getActiveTrip();
  const legs = await prisma.location.findMany({
    where: { tripId: trip.id, parentId: null, status: { not: "DROPPED" } },
    orderBy: { orderIndex: "asc" },
  });
  const edges = await prisma.edge.findMany({ where: { tripId: trip.id } });

  const conflicts: string[] = [];
  for (let i = 1; i < legs.length; i++) {
    const prev = legs[i - 1], cur = legs[i];
    if (prev.departureDate && cur.arrivalDate && cur.arrivalDate < prev.departureDate) {
      conflicts.push(`${prev.name} ends ${prev.departureDate.toISOString().slice(0,10)} but ${cur.name} starts ${cur.arrivalDate.toISOString().slice(0,10)}`);
    }
    const hasEdge = edges.some((e) => e.fromLocationId === prev.id && e.toLocationId === cur.id);
    if (!hasEdge) conflicts.push(`Missing transit edge: ${prev.name} → ${cur.name}`);
  }
  return {
    legs_count: legs.length,
    edges_count: edges.length,
    conflicts,
    healthy: conflicts.length === 0,
  };
}

// Streaming variant of runCompassTool for sub-agent calls (query_scout / query_sky).
// Yields SubAgentEvents as they happen, then a final 'result' event.
export async function* runCompassToolStream(
  name: string, input: any, sessionId: string, memberEmail: string | null,
): AsyncGenerator<ToolStreamEvent> {
  if (name === "query_scout") {
    let finalText = "";
    let sources: string[] = [];
    for await (const ev of runScoutStream(input.question, input.scope)) {
      yield { type: "sub", agent: "scout", event: ev };
      if (ev.type === "done") {
        finalText = ev.finalText || finalText;
        sources = ev.sources;
      } else if (ev.type === "text" && ev.text) {
        finalText += ev.text;
      }
    }
    yield { type: "result", result: { text: finalText, sources } };
    return;
  }

  if (name === "query_sky") {
    let options: any[] = [];
    let note: string | undefined;
    let research: unknown;
    let mode: string | undefined;
    for await (const ev of runSkyStream({
      origin: input.origin,
      destination: input.destination,
      dateRange: input.date_range,
      flexibilityDays: input.flexibility_days,
      stops: input.stops,
      include_airlines: input.include_airlines,
      exclude_airlines: input.exclude_airlines,
      cabin_class: input.cabin_class,
      originLat: input.origin_lat, originLng: input.origin_lng,
      destLat: input.dest_lat, destLng: input.dest_lng,
    })) {
      yield { type: "sub", agent: "sky", event: ev };
      if (ev.type === "done") {
        options = ev.options;
        note = ev.note;
        research = ev.research;
        mode = ev.mode;
      }
    }
    yield { type: "result", result: { options, note, research, mode } };
    return;
  }

  // Non-streaming tools fall through to the existing runner.
  const out = await runCompassTool(name, input, sessionId, memberEmail);
  yield { type: "result", result: out.result, sideEffect: out.sideEffect };
}
