"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Mail, Copy, Check, RefreshCcw, Trash2, Loader2, Send } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { inviteUrl as buildInviteUrl } from "@/lib/public-url";

interface Member {
  id: string;
  email: string;
  token: string;
  addedAt: string;
  lastSeenAt: string | null;
  revoked: boolean;
}

interface Props {
  tripId: string;
  tripName: string;
}

function fmtRel(iso: string | null): string {
  if (!iso) return "not yet";
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  return `${d}d ago`;
}

export function MembersPanel({ tripId, tripName }: Props) {
  const qc = useQueryClient();
  const [emailInput, setEmailInput] = React.useState("");
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = React.useState<Member | null>(null);

  const { data, isLoading } = useQuery<{ members: Member[] }>({
    queryKey: ["members", tripId],
    queryFn: () => fetch(`/api/trips/${tripId}/members`).then((r) => r.json()),
    staleTime: 10_000,
  });

  // Always render the PUBLIC invite URL (sol-gap.netlify.app) — not the
  // current browser origin, which would be localhost on the owner's Mac and
  // useless to share with anyone.
  const inviteUrlFor = (token: string) => buildInviteUrl(token);

  const add = useMutation({
    mutationFn: async () => {
      // Server now picks the public base URL itself — we deliberately
      // don't pass baseUrl so we can't accidentally leak localhost into
      // the outbound email body.
      const r = await fetch(`/api/trips/${tripId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailInput.trim() }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "add failed");
      return r.json();
    },
    onSuccess: (res: { emailSent: boolean; emailError: string | null; inviteUrl: string }) => {
      setEmailInput("");
      qc.invalidateQueries({ queryKey: ["members", tripId] });
      if (res.emailSent) {
        toast.success("Invite sent — they'll get an email with the link");
      } else {
        toast.warning(`Member added, but email failed: ${res.emailError ?? "unknown"}. Copy the link instead.`);
      }
    },
    onError: (e: Error) => toast.error(`Add failed: ${e.message}`),
  });

  const revoke = useMutation({
    mutationFn: async (memberId: string) => {
      const r = await fetch(`/api/trips/${tripId}/members/${memberId}`, { method: "DELETE" });
      if (!r.ok) throw new Error("revoke failed");
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["members", tripId] });
      toast.success("Access revoked");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rotate = useMutation({
    mutationFn: async (memberId: string) => {
      const r = await fetch(`/api/trips/${tripId}/members/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rotate: true }),
      });
      if (!r.ok) throw new Error("rotate failed");
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["members", tripId] });
      toast.success("New invite link issued — old one stopped working");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const copyLink = async (m: Member) => {
    try {
      await navigator.clipboard.writeText(inviteUrlFor(m.token));
      setCopiedId(m.id);
      setTimeout(() => setCopiedId((c) => (c === m.id ? null : c)), 1500);
    } catch {
      toast.error("Copy failed — select the text manually");
    }
  };

  const active = (data?.members ?? []).filter((m) => !m.revoked);
  const revoked = (data?.members ?? []).filter((m) => m.revoked);

  return (
    <div className="space-y-3">
      <div>
        <p className="text-label text-text-dim">
          invite people to "{tripName}"
        </p>
        <p className="mt-1 text-[11px] text-text-muted">
          They'll get an email with a private link. Clicking it gives them full edit access to this trip only — no sign-in.
        </p>
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <div className="relative flex-1">
          <Mail className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-dim" />
          <Input
            type="email"
            placeholder="buddy@example.com"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            className="pl-8"
            required
          />
        </div>
        <Button type="submit" disabled={add.isPending || !emailInput.trim()}>
          {add.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
          {add.isPending ? "Sending…" : "Send invite"}
        </Button>
      </form>

      {isLoading ? (
        <p className="text-[11px] text-text-dim">Loading members…</p>
      ) : active.length === 0 ? (
        <p className="rounded-md border border-line bg-bg-base/40 p-3 text-center text-[11px] text-text-dim">
          No one invited yet.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {active.map((m) => (
            <li key={m.id} className="rounded-md border border-line bg-bg-base/40 p-2.5">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-text">{m.email}</p>
                  <p className="text-micro mt-0.5 text-text-muted">
                    invited {fmtRel(m.addedAt)} · last seen {fmtRel(m.lastSeenAt)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => copyLink(m)}
                  title="Copy invite link"
                >
                  {copiedId === m.id ? (
                    <Check className="h-3 w-3 text-accent-mint" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedId === m.id ? "copied" : "copy link"}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => rotate.mutate(m.id)}
                  disabled={rotate.isPending}
                  title="Rotate token (invalidate old link)"
                >
                  <RefreshCcw className="h-3 w-3" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => setPendingRevoke(m)}
                  disabled={revoke.isPending}
                  className="hover:text-accent-red"
                  title="Revoke"
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {revoked.length > 0 && (
        <details className="text-[11px] text-text-dim">
          <summary className="cursor-pointer font-mono uppercase tracking-[.14em] hover:text-text">
            revoked ({revoked.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {/* Re-invite = type the email into the form above; no dead
                per-row control here. */}
            {revoked.map((m) => (
              <li key={m.id} className="rounded-md border border-line/40 bg-bg-base/30 px-2.5 py-1.5">
                <span className="truncate text-text-muted line-through">{m.email}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <ConfirmDialog
        open={pendingRevoke !== null}
        onOpenChange={(o) => { if (!o) setPendingRevoke(null); }}
        title="Revoke access?"
        description={pendingRevoke ? `${pendingRevoke.email}'s invite link will stop working immediately.` : undefined}
        confirmLabel="Revoke"
        onConfirm={() => { if (pendingRevoke) revoke.mutate(pendingRevoke.id); }}
      />
    </div>
  );
}
