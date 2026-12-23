"use client";
import * as React from "react";
import { ChevronDown, Search, Plane, MapPin, ListChecks, Brain, Wrench, Mail, Compass as CompassIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const TOOL_ICONS: Record<string, React.ReactNode> = {
  query_scout: <Search className="h-3 w-3" />,
  query_sky: <Plane className="h-3 w-3" />,
  add_location: <MapPin className="h-3 w-3" />,
  update_location: <MapPin className="h-3 w-3" />,
  remove_location: <MapPin className="h-3 w-3" />,
  reorder_locations: <MapPin className="h-3 w-3" />,
  add_edge: <Plane className="h-3 w-3" />,
  update_edge: <Plane className="h-3 w-3" />,
  add_task: <ListChecks className="h-3 w-3" />,
  update_task: <ListChecks className="h-3 w-3" />,
  read_memory: <Brain className="h-3 w-3" />,
  write_memory: <Brain className="h-3 w-3" />,
  validate_plan: <Wrench className="h-3 w-3" />,
  get_plan_summary: <CompassIcon className="h-3 w-3" />,
  email_cameron: <Mail className="h-3 w-3" />,
  search_gmail: <Mail className="h-3 w-3" />,
  get_gmail_message: <Mail className="h-3 w-3" />,
  // Sub-agent (Scout) tools
  web_search: <Search className="h-3 w-3" />,
  weather_lookup: <Search className="h-3 w-3" />,
  currency_convert: <Search className="h-3 w-3" />,
  google_flights_search: <Plane className="h-3 w-3" />,
  duffel_search: <Plane className="h-3 w-3" />,
  web_flight_search: <Plane className="h-3 w-3" />,
  estimate_price: <Plane className="h-3 w-3" />,
};

// Status shows as a dot + a word — the card chrome itself stays quiet so a
// burst of tool calls reads as a checklist, not a wall of colored alerts.
const STATUS_DOT: Record<string, string> = {
  running: "bg-accent-amber animate-pulseSoft",
  ok:      "bg-accent-mint",
  error:   "bg-accent-red",
};
const STATUS_TEXT: Record<string, string> = {
  running: "text-accent-amber",
  ok:      "text-accent-mint/80",
  error:   "text-accent-red",
};

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
  output?: unknown;
  status: "running" | "ok" | "error";
  // Optional nested events from sub-agents (Scout/Sky), captured in real time.
  subEvents?: SubEvent[];
}

export interface SubEvent {
  agent: "scout" | "sky";
  kind: "tool" | "text" | "done" | "error";
  // For tool sub-events:
  tool?: { id: string; name: string; input: unknown; output?: unknown; status: "running" | "ok" | "error" };
  // For text sub-events (Scout's freeform reply):
  text?: string;
  error?: string;
}

export function ToolCallCard({ call }: { call: ToolCall }) {
  const [open, setOpen] = React.useState(false);
  const summary = summarize(call);
  const isSubAgent = call.name === "query_scout" || call.name === "query_sky";

  // Expand sub-agent calls when they START running (status transition only —
  // not on every render, so the user can still collapse a running card).
  // Auto-collapse 4s after a sub-agent finishes.
  React.useEffect(() => {
    if (!isSubAgent) return;
    if (call.status === "running") setOpen(true);
    if (call.status === "ok") {
      const t = setTimeout(() => setOpen(false), 4000);
      return () => clearTimeout(t);
    }
  }, [isSubAgent, call.status]);

  return (
    <div className="overflow-hidden rounded-md border border-line bg-bg-raised">
      {/* One-line chip: dot · icon · name · summary · status. Details on demand. */}
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors duration-fast ease-out hover:bg-bg-hover"
        aria-expanded={open}
      >
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT[call.status])} />
        <span className="shrink-0 text-text-dim">{TOOL_ICONS[call.name] || <Wrench className="h-3 w-3" />}</span>
        <span className="shrink-0 font-mono text-[11px] tracking-[.04em] text-text-muted">{call.name}</span>
        {summary && (
          <span className="text-micro min-w-0 truncate normal-case tracking-normal text-text-dim">
            {summary}
          </span>
        )}
        <span className={cn("text-micro ml-auto shrink-0 tabular-nums", STATUS_TEXT[call.status])}>
          {call.status === "running" ? "···" : call.status}
        </span>
        <ChevronDown className={cn("h-3 w-3 shrink-0 text-text-dim transition-transform duration-fast ease-out", open && "rotate-180")} />
      </button>

      {/* Expanded — the machine-readable detail, never shown by default. */}
      {open && (
        <div className="space-y-1.5 border-t border-line px-2.5 py-2">
          <p className="text-micro text-text-dim">IN / OUT</p>
          <pre className="max-h-72 overflow-auto rounded-sm border border-line bg-bg-base p-2 font-mono text-[10px] leading-relaxed text-text-muted">
{JSON.stringify({ input: call.input, output: call.output }, null, 2)}
          </pre>
        </div>
      )}

      {/* Sub-events — live feed while a sub-agent runs, tucked away after. */}
      {call.subEvents && call.subEvents.length > 0 && (open || call.status === "running") && (
        <div className="space-y-1 border-t border-line py-1.5 pl-4 pr-2.5">
          <div className="space-y-1 border-l-2 border-line pl-2">
            {call.subEvents.map((s, i) => (
              <SubEventRow key={i} sub={s} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SubEventRow({ sub }: { sub: SubEvent }) {
  if (sub.kind === "tool" && sub.tool) {
    return (
      <div className="text-micro flex items-center gap-1.5 px-1 py-0.5 normal-case tracking-normal">
        <span className={cn("h-1 w-1 shrink-0 rounded-full", STATUS_DOT[sub.tool.status])} />
        <span className="shrink-0 text-text-dim">
          {TOOL_ICONS[sub.tool.name] || <Wrench className="h-2.5 w-2.5" />}
        </span>
        <span className="shrink-0 font-mono uppercase text-text-dim">{sub.agent}</span>
        <span className="shrink-0 text-text-dim">›</span>
        <span className="shrink-0 font-mono text-text-muted">{sub.tool.name}</span>
        <span className="min-w-0 truncate text-text-dim">
          {summarizeToolInput(sub.tool.name, sub.tool.input)}
        </span>
      </div>
    );
  }
  if (sub.kind === "text" && sub.text) {
    return (
      <div className="text-micro whitespace-pre-wrap rounded-sm bg-bg-base px-2 py-1 normal-case tracking-normal text-text-muted">
        <span className="mr-1 font-mono uppercase text-accent-violet">{sub.agent}</span>
        {sub.text.length > 200 ? sub.text.slice(0, 200) + "…" : sub.text}
      </div>
    );
  }
  if (sub.kind === "error" && sub.error) {
    return (
      <div className="text-micro rounded-sm border border-accent-red/30 bg-accent-red/10 px-2 py-1 normal-case tracking-normal text-accent-red">
        {sub.agent}: {sub.error}
      </div>
    );
  }
  return null;
}

function summarize(call: ToolCall): string {
  return summarizeToolInput(call.name, call.input);
}

function summarizeToolInput(name: string, input: unknown): string {
  const i = input as any;
  if (!i) return "";
  if (name === "query_scout") return i.question?.slice(0, 80) || "";
  if (name === "query_sky") return `${i.origin || "?"} → ${i.destination || "?"}`;
  if (name === "add_location") return i.name || "";
  if (name === "update_location") return i.id ? `id ${String(i.id).slice(0, 6)}…` : "";
  if (name === "remove_location") return i.id ? `id ${String(i.id).slice(0, 6)}…` : "";
  if (name === "add_task") return `${i.category}: ${(i.title || "").slice(0, 60)}`;
  if (name === "update_task") return i.id ? `id ${String(i.id).slice(0, 6)}…` : "";
  if (name === "read_memory") return `${i.namespace}/${i.key}`;
  if (name === "write_memory") return `${i.namespace}/${i.key}`;
  if (name === "web_search") return i.query?.slice(0, 80) || "";
  if (name === "weather_lookup") return `(${i.lat},${i.lng}) m=${i.month}`;
  if (name === "currency_convert") return `${i.from} → ${i.to}`;
  if (name === "google_flights_search") return `${i.originIata || i.origin || "?"} → ${i.destIata || i.destination || "?"} ${i.date || ""}`;
  if (name === "duffel_search") return `${i.originIata || i.origin || "?"} → ${i.destIata || i.destination || "?"} ${i.date || ""}`;
  if (name === "web_flight_search") return `${i.origin || "?"} → ${i.destination || "?"} ${i.dateRange || ""}`;
  if (name === "search_gmail") return (i.query || "").slice(0, 80);
  if (name === "get_gmail_message") return i.message_id ? `id ${String(i.message_id).slice(0, 8)}…` : "";
  if (name === "email_cameron") return (i.subject || "").slice(0, 60);
  if (name === "validate_plan") return "checking date overlaps + missing edges";
  if (name === "get_plan_summary") return "loading plan";
  return "";
}

// Compass's pre-tool reasoning. Not a tool call — its own quiet block.
export function ThinkingCard({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false);
  const trimmed = text.trim();
  if (!trimmed) return null;
  const preview = trimmed.length > 80 ? trimmed.slice(0, 80) + "…" : trimmed;
  return (
    <div className="overflow-hidden rounded-md border border-line bg-transparent">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors duration-fast ease-out hover:bg-bg-hover"
        aria-expanded={open}
      >
        <Brain className="h-3 w-3 shrink-0 text-accent-violet/80" />
        <span className="shrink-0 font-mono text-[11px] tracking-[.04em] text-accent-violet/80">thinking</span>
        <span className="text-micro min-w-0 truncate italic normal-case tracking-normal text-text-dim">{preview}</span>
        <ChevronDown className={cn("ml-auto h-3 w-3 shrink-0 text-text-dim transition-transform duration-fast ease-out", open && "rotate-180")} />
      </button>
      {open && (
        <p className="text-micro whitespace-pre-wrap border-t border-line px-2.5 py-2 italic leading-relaxed normal-case tracking-normal text-text-muted">
          {trimmed}
        </p>
      )}
    </div>
  );
}
