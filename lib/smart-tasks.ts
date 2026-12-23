// Smart auto-tasks: triggers fired when locations are added/changed.
// Centralized here so the API routes, Compass, and the needs engine
// (lib/agents/needs-engine.ts) all share the same country rules.

import type { TaskCategory, Priority } from "@/lib/types";

export interface AutoTask {
  category: TaskCategory;
  priority: Priority;
  title: string;
  notes?: string;
  // Known fee in USD (visa fee, permit) — feeds Task.costEstimateUsd so the
  // Predict budget sees it. Leave undefined when the fee isn't a stable,
  // well-known number: never invent prices.
  costEstimateUsd?: number;
  // How many days BEFORE the leg's arrival the task should be due. The needs
  // engine converts this to a concrete dueDate. Undefined = no due date.
  dueLeadDays?: number;
}

// Keyed by ISO country code.
const COUNTRY_RULES: Record<string, AutoTask[]> = {
  BR: [
    { category: "VACCINE", priority: "P0", title: "Yellow fever vaccine before Brazil entry",
      notes: "Required for Amazon entry; often required by next country if last entry was Brazil. Window: ≥10 days before departure for the certificate to be valid.",
      dueLeadDays: 21 },
  ],
  AR: [
    { category: "DOC", priority: "P2", title: "Argentina entry — 90-day visa-free",
      notes: "US passport gets 90 days visa-free. No tourist tax in 2026 unless re-introduced — verify before flying.",
      dueLeadDays: 30 },
    { category: "GEAR", priority: "P1", title: "Patagonia trekking layers + rain shell",
      notes: "Fitz Roy day hikes need wind/rain shell, warm layers, broken-in shoes. Buy or verify gear before the leg — Patagonia-town prices are brutal.",
      dueLeadDays: 30 },
  ],
  MA: [
    { category: "DOC", priority: "P2", title: "Morocco entry — 90-day visa-free",
      notes: "US passport: 90 days visa-free.", dueLeadDays: 30 },
  ],
  EG: [
    { category: "VISA", priority: "P1", title: "Egypt visa on arrival ($25)",
      notes: "Or e-Visa in advance. Single-entry, 30 days. Verify with consulate before flying.",
      costEstimateUsd: 25, dueLeadDays: 30 },
  ],
  TH: [
    { category: "DOC", priority: "P2", title: "Thailand entry — 30-day visa-free", notes: "US passport.", dueLeadDays: 30 },
    { category: "DOC", priority: "P0", title: "Pin Tomorrowland Thailand exact dates",
      notes: "Hard date anchor — everything else sequences around this.", dueLeadDays: 120 },
  ],
  JP: [
    { category: "VISA", priority: "P0", title: "Japan Working Holiday Visa application",
      notes: "One per country lifetime. Apply early — processing varies. Required for paid lifty work.",
      dueLeadDays: 90 },
    { category: "JOB", priority: "P0", title: "Apply to Niseko ski-lifty roles (Aug–Sep 2026)",
      notes: "Niseko United is the Icon Pass mountain. Apply directly to resorts, not aggregators.",
      dueLeadDays: 90 },
    { category: "GEAR", priority: "P1", title: "Ski-season gear check for Japan",
      notes: "Base layers, gloves, goggles; boots/skis usually rentable or staff-discounted at the resort. Verify what the lifty gig comps before buying.",
      dueLeadDays: 45 },
  ],
  AU: [
    { category: "VISA", priority: "P0", title: "Australia Working Holiday Visa (subclass 417)",
      notes: "Online application; ~A$650 (≈$420 USD — verify current fee). Required for paid work. Don't burn the Japan one before this.",
      costEstimateUsd: 420, dueLeadDays: 90 },
  ],
  NZ: [
    { category: "DOC", priority: "P1", title: "NZ Electronic Travel Authority (NZeTA)",
      notes: "Required for visa-waiver entry, NZ$23 (≈$14 USD). 2-year validity.",
      costEstimateUsd: 14, dueLeadDays: 30 },
  ],
};

export function autoTasksForCountry(code: string): AutoTask[] {
  return COUNTRY_RULES[code.toUpperCase()] ?? [];
}

// Used by the trip API on add: returns a list of "new task suggestions"
// that the client can show as a one-tap "create these now?" prompt.
export function suggestionsForLeg(opts: { countryCode: string; existingTitles: Set<string> }): AutoTask[] {
  const rules = autoTasksForCountry(opts.countryCode);
  return rules.filter((r) => !opts.existingTitles.has(r.title));
}
