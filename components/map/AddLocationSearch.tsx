"use client";
import * as React from "react";
import { Input } from "@/components/ui/input";
import { Plus, Search } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

interface GeoResult {
  name: string; fullName: string; lat: number; lng: number; countryCode: string;
}

export function AddLocationSearch() {
  const [q, setQ] = React.useState("");
  const [results, setResults] = React.useState<GeoResult[]>([]);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [highlightIdx, setHighlightIdx] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const abortRef = React.useRef<AbortController | null>(null);
  const seqRef = React.useRef(0);
  const qc = useQueryClient();

  React.useEffect(() => {
    const opener = () => { inputRef.current?.focus(); setOpen(true); };
    window.addEventListener("gp:focus-add-location", opener);
    return () => window.removeEventListener("gp:focus-add-location", opener);
  }, []);

  // Close the dropdown on pointerdown outside.
  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  // Abort the in-flight geocode + sequence-guard so a slow earlier response
  // can never overwrite the results of a later keystroke.
  const search = React.useCallback(async (term: string) => {
    abortRef.current?.abort();
    if (!term.trim()) { setResults([]); setBusy(false); return; }
    const ctl = new AbortController();
    abortRef.current = ctl;
    const seq = ++seqRef.current;
    setBusy(true);
    try {
      const r = await fetch(`/api/geocode?q=${encodeURIComponent(term)}`, { signal: ctl.signal });
      const data: GeoResult[] = await r.json();
      if (seq === seqRef.current) {
        setResults(data);
        setHighlightIdx(0);
      }
    } catch {
      // aborted or network error — newer request owns the UI
    } finally {
      if (seq === seqRef.current) setBusy(false);
    }
  }, []);

  const debouncedSearch = React.useMemo(() => {
    let t: ReturnType<typeof setTimeout>;
    return (term: string) => {
      clearTimeout(t);
      t = setTimeout(() => search(term), 220);
    };
  }, [search]);

  const onChange = (v: string) => {
    setQ(v);
    setOpen(true);
    debouncedSearch(v);
  };

  // Optimistic add: the pin appears on the map immediately; rolled back if
  // the POST fails, reconciled with the real row on invalidation.
  const add = async (r: GeoResult) => {
    const tmpId = `tmp-${Date.now()}`;
    qc.setQueryData<any>(["trip"], (t: any) =>
      t?.locations
        ? {
            ...t,
            locations: [...t.locations, {
              id: tmpId, name: r.name, parentId: null, lat: r.lat, lng: r.lng,
              status: "TENTATIVE", arrivalDate: null, departureDate: null,
              countryCode: r.countryCode || "??",
            }],
          }
        : t,
    );
    setQ(""); setResults([]); setOpen(false); setBusy(true);
    try {
      const resp = await fetch("/api/locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: r.name,
          countryCode: r.countryCode || "??",
          lat: r.lat,
          lng: r.lng,
          status: "TENTATIVE",
        }),
      });
      if (!resp.ok) throw new Error(await resp.text());
      toast.success(`Added ${r.name}`);
    } catch (e: any) {
      qc.setQueryData<any>(["trip"], (t: any) =>
        t?.locations ? { ...t, locations: t.locations.filter((l: any) => l.id !== tmpId) } : t,
      );
      toast.error(`Failed: ${e.message}`);
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ["trip"] });
    }
  };

  const listOpen = open && results.length > 0;

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") { setOpen(false); return; }
    if (!listOpen) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[highlightIdx];
      if (r) add(r);
    }
  };

  return (
    <div className="relative" ref={containerRef}>
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-dim" />
          <Input
            ref={inputRef}
            placeholder="Add a location… (e.g. Marrakech)"
            className="pl-8"
            value={q}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => q && setOpen(true)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded={listOpen}
            aria-controls="add-location-results"
            aria-activedescendant={listOpen ? `add-location-opt-${highlightIdx}` : undefined}
            aria-autocomplete="list"
          />
        </div>
        {busy && <span className="font-mono text-[10px] uppercase text-text-dim">…</span>}
      </div>
      {listOpen && (
        <div
          id="add-location-results"
          role="listbox"
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-md border border-line bg-bg-raised shadow-3"
        >
          {results.map((r, i) => (
            <button
              key={`${r.lat},${r.lng}`}
              id={`add-location-opt-${i}`}
              role="option"
              aria-selected={i === highlightIdx}
              type="button"
              onClick={() => add(r)}
              onMouseEnter={() => setHighlightIdx(i)}
              className={
                "flex w-full items-start gap-2 border-b border-line px-3 py-2 text-left transition-colors duration-fast " +
                (i === highlightIdx ? "bg-line" : "hover:bg-line")
              }
            >
              <Plus className="mt-0.5 h-3.5 w-3.5 text-accent-cyan" />
              <div className="flex-1">
                <div className="text-sm text-text">{r.name}</div>
                <div className="text-xs text-text-dim">{r.fullName}</div>
              </div>
              <span className="font-mono text-[10px] text-text-dim">{r.countryCode || "??"}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
