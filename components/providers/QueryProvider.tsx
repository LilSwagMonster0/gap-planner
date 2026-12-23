"use client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useEffect } from "react";

// Cross-document cache invalidation — when one browser tab mutates trip
// data, fan it out to all open tabs of the app via BroadcastChannel so the
// map / calendar / budget update immediately instead of waiting for a poll.
const CHANNEL = "gp.invalidate";

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // 30s stale time + refetch on window focus = quick correction
            // when state diverges (e.g. Compass mutated something, you tab
            // back to the budget page) without refiring every query on each
            // focus. Live updates ride BroadcastChannel invalidation.
            staleTime: 30_000,
            refetchOnWindowFocus: true,
            retry: 1,
          },
        },
      })
  );

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel(CHANNEL);
    bc.onmessage = (ev) => {
      const data = ev.data as { keys: Array<unknown[]> } | undefined;
      if (!data?.keys) return;
      for (const k of data.keys) {
        client.invalidateQueries({ queryKey: k as any });
      }
    };
    return () => bc.close();
  }, [client]);

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

// Helper for any caller (mutations, ChatPanel post-stream, etc.) to fan
// invalidation across browser tabs. Local invalidation still happens via
// the caller's qc.invalidateQueries — this just notifies siblings.
export function broadcastInvalidate(keys: Array<unknown[]>): void {
  if (typeof BroadcastChannel === "undefined") return;
  try {
    const bc = new BroadcastChannel(CHANNEL);
    bc.postMessage({ keys });
    bc.close();
  } catch { /* not supported */ }
}
