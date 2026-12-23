"use client";
import * as React from "react";
import { ShieldCheck, AlertTriangle, MapPin, Phone, Heart, Coins, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn, safeJSON } from "@/lib/utils";

export interface RiskBriefData {
  scams: string[];
  safeAreas: string[];
  avoidAreas: string[];
  embassy: { phone: string | null; address: string | null };
  emergency: string | null;
  culturalNotes: string[];
  healthTips: string[];
  financialTips: string[];
  lastUpdated?: string;
}

export function RiskBrief({
  raw,
  locationName,
  onRequest,
}: {
  raw: string | null;
  locationName: string;
  onRequest: () => void;
}) {
  const data = safeJSON<RiskBriefData | null>(raw, null);

  if (!data) {
    return (
      <div className="rounded-md border border-dashed border-line bg-bg-raised/30 p-3 text-xs">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-3 w-3 text-text-dim" />
          <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">safety brief</p>
        </div>
        <p className="mt-1 text-text-muted">
          No safety brief for {locationName} yet.
        </p>
        <Button size="sm" onClick={onRequest} className="mt-2 uppercase tracking-[.14em]">
          Ask Compass to research →
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-md border border-line bg-bg-raised/40 p-3 text-xs">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-3 w-3 text-accent-cyan" />
        <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">
          safety brief · {locationName}
        </p>
      </div>

      <Section icon={AlertTriangle} title="scams to watch" items={data.scams} tone="warn" />
      <Section icon={MapPin} title="safe areas" items={data.safeAreas} tone="ok" />
      <Section icon={MapPin} title="avoid" items={data.avoidAreas} tone="bad" />
      <Section icon={BookOpen} title="cultural" items={data.culturalNotes} />
      <Section icon={Heart} title="health" items={data.healthTips} />
      <Section icon={Coins} title="money" items={data.financialTips} />

      {(data.embassy.phone || data.embassy.address || data.emergency) && (
        <div className="rounded-md border border-line/60 bg-bg-base/40 p-2">
          <div className="flex items-center gap-1.5">
            <Phone className="h-3 w-3 text-text-dim" />
            <p className="font-mono text-[10px] uppercase tracking-[.14em] text-text-dim">contacts</p>
          </div>
          <ul className="mt-1 space-y-0.5">
            {data.emergency && <li className="text-text">Local 911-equivalent: <span className="font-mono">{data.emergency}</span></li>}
            {data.embassy.phone && <li className="text-text">US embassy: <span className="font-mono">{data.embassy.phone}</span></li>}
            {data.embassy.address && <li className="text-text-muted">{data.embassy.address}</li>}
          </ul>
        </div>
      )}

      {/* Demoted: a quiet trailing action, not a full-width content-level button. */}
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={onRequest} className="uppercase tracking-[.14em]">
          refresh brief
        </Button>
      </div>
    </div>
  );
}

function Section({
  icon: Icon, title, items, tone,
}: {
  icon: React.ElementType;
  title: string;
  items: string[];
  tone?: "ok" | "warn" | "bad";
}) {
  if (!items || items.length === 0) return null;
  const accent =
    tone === "ok" ? "text-accent-mint" :
    tone === "warn" ? "text-accent-amber" :
    tone === "bad" ? "text-accent-red" :
    "text-text-dim";
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <Icon className={cn("h-3 w-3", accent)} />
        <p className={cn("font-mono text-[10px] uppercase tracking-[.14em]", accent)}>{title}</p>
      </div>
      <ul className="mt-0.5 space-y-0.5 pl-4">
        {items.map((it, i) => (
          <li key={i} className="list-disc text-text-muted marker:text-text-dim">{it}</li>
        ))}
      </ul>
    </div>
  );
}
