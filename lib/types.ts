// Shared TS types and runtime-validated enums (SQLite has no native enums).
import { z } from "zod";

export const LocationStatus = ["PLANNED", "TENTATIVE", "BOOKED", "DROPPED"] as const;
export type LocationStatus = (typeof LocationStatus)[number];

export const EdgeStatus = ["UNPLANNED", "RESEARCHING", "BOOKED"] as const;
export type EdgeStatus = (typeof EdgeStatus)[number];

export const TaskCategory = [
  "VISA", "FLIGHT", "HOSTEL", "JOB", "VACCINE", "GEAR", "MONEY", "DOC", "MISC",
] as const;
export type TaskCategory = (typeof TaskCategory)[number];

export const Priority = ["P0", "P1", "P2"] as const;
export type Priority = (typeof Priority)[number];

export const TaskStatus = ["TODO", "DOING", "BLOCKED", "DONE"] as const;
export type TaskStatus = (typeof TaskStatus)[number];

export const TransitMode = ["flight", "bus", "train", "hitchhike", "ferry", "drive", "walk"] as const;
export type TransitMode = (typeof TransitMode)[number];

// One physical hop inside a transit option: a single flight number, a single
// bus ride. A direct flight has one segment; a self-connect has two or more.
// Times are stored as the operator prints them (local to each airport) —
// free-form strings, not Dates, so "8:35pm Tue Aug 18" survives round-tripping
// without a timezone guess. Anything here came off a confirmation email or a
// live Sky/schedule result; never a reconstruction from memory.
export const TransitSegmentSchema = z.object({
  carrier: z.string().optional(),        // "Azul", "GOL"
  flightNumber: z.string().optional(),   // "AD4445", "G31879"
  fromCode: z.string().optional(),       // "STM"
  fromName: z.string().optional(),       // "Santarém"
  toCode: z.string().optional(),
  toName: z.string().optional(),
  departTime: z.string().optional(),     // "04:05 Aug 23" / "2026-08-23 04:05"
  arriveTime: z.string().optional(),
  durationHrs: z.number().nonnegative().optional(),
  notes: z.string().optional(),          // "carry-on only", "12kg"
});
export type TransitSegment = z.infer<typeof TransitSegmentSchema>;

export const TransitOptionSchema = z.object({
  mode: z.enum(TransitMode),
  durationHrs: z.number().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  providerLink: z.string().url().optional(),
  notes: z.string().optional(),
  // Structured itinerary. Optional — older edges only carry prose in `notes`.
  segments: z.array(TransitSegmentSchema).optional(),
  confirmation: z.string().optional(),   // booking ref / PNR, e.g. "ABC123"
  ticketNumber: z.string().optional(),   // e-ticket, e.g. "000-0000000000"
  bookedVia: z.string().optional(),      // "Budgetair", "Booking.com"
});
export type TransitOption = z.infer<typeof TransitOptionSchema>;

export const StaySchema = z.object({
  name: z.string(),
  url: z.string().url(),
  source: z.enum(["hostelworld", "workaway", "worldpackers", "wwoof", "airbnb", "booking", "manual"]),
  priceUsd: z.number().nonnegative().optional(),
  dates: z.string().optional(),
  notes: z.string().optional(),
});
export type Stay = z.infer<typeof StaySchema>;

export const PhotoSchema = z.object({
  url: z.string().url(),
  credit: z.string().optional(),
  source: z.string().optional(),
});
export type Photo = z.infer<typeof PhotoSchema>;

export const FlightCheckSchema = z.object({
  checkedAt: z.string(),
  lowestPriceUsd: z.number().nonnegative(),
  providerLink: z.string().url().optional(),
  notes: z.string().optional(),
});
export type FlightCheck = z.infer<typeof FlightCheckSchema>;

// ── Palette (JS mirror of the CSS custom properties in app/globals.css).
// These literal strings exist for maplibre paint expressions and inline
// styles, which cannot read CSS vars. Change values in BOTH files or not
// at all. Cyan is the interaction/selection color ONLY — statuses and
// transit modes deliberately avoid it so dots/lines never read as UI.

/** Accent family — matches --cyan/--mint/--violet/--amber/--red/--ice. */
export const ACCENT = {
  cyan:   "rgb(109 243 255)",
  mint:   "rgb(91 255 181)",
  green:  "rgb(91 255 181)", // legacy alias of mint
  violet: "rgb(180 155 255)",
  amber:  "rgb(255 197 107)",
  red:    "rgb(255 107 133)",
  ice:    "rgb(120 200 255)",
} as const;

/** Ink ramp — matches --ink-1/2/3. */
export const INK = {
  primary: "rgb(230 241 255)",
  muted:   "rgb(157 178 206)",
  dim:     "rgb(92 110 133)",
} as const;

/** Surfaces — matches --bg-0/1/2/3. */
export const SURFACE = {
  base:   "rgb(3 5 10)",
  raised: "rgb(6 9 18)",
  panel:  "rgb(10 14 25)",
  hover:  "rgb(16 22 36)",
} as const;

/** Pin/dot colors by location status. PLANNED is ice (not cyan). */
export const STATUS_COLOR: Record<LocationStatus, string> = {
  PLANNED:   "rgb(120 200 255)",
  TENTATIVE: "rgb(157 178 206)",
  BOOKED:    "rgb(91 255 181)",
  DROPPED:   "rgb(92 110 133)",
};

/** Line/chip colors by transit mode — a distinct family from STATUS_COLOR
    so flight/train lines never impersonate PLANNED/BOOKED dots. */
export const MODE_COLOR: Record<TransitMode, string> = {
  flight:    "rgb(140 170 255)",
  bus:       "rgb(255 197 107)",
  train:     "rgb(91 220 160)",
  hitchhike: "rgb(157 178 206)",
  ferry:     "rgb(96 205 235)",
  drive:     "rgb(180 155 255)",
  walk:      "rgb(220 220 220)",
};

/** Fallback for unknown/missing transit modes — replaces the copy-pasted
    "rgb(180,180,180)" literals scattered across calendar/leg components. */
export const MODE_FALLBACK = "rgb(157 178 206)";

export const CATEGORY_ICON: Record<TaskCategory, string> = {
  VISA:    "🛂",
  FLIGHT:  "✈️",
  HOSTEL:  "🏨",
  JOB:     "💼",
  VACCINE: "💉",
  GEAR:    "🎒",
  MONEY:   "💵",
  DOC:     "📄",
  MISC:    "•",
};
