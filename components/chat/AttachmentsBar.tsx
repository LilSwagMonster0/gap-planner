"use client";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Paperclip, X, FileText, Image as ImageIcon, FileJson, FileSpreadsheet, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

interface Attachment {
  id: string;
  sessionId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string | null;
  uploadedAt: string;
}

interface Props {
  sessionId: string;
  disabled?: boolean;
}

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.txt,.md,.csv,.json,application/pdf,image/png,image/jpeg,image/webp,image/heic,image/heif,text/plain,text/markdown,text/csv,application/json";

function iconFor(mime: string) {
  if (mime.startsWith("image/")) return ImageIcon;
  if (mime === "application/json") return FileJson;
  if (mime === "text/csv") return FileSpreadsheet;
  return FileText;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export function AttachmentsBar({ sessionId, disabled }: Props) {
  const qc = useQueryClient();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [pendingRemove, setPendingRemove] = React.useState<Attachment | null>(null);

  const { data: attachments } = useQuery<Attachment[]>({
    queryKey: ["attachments", sessionId],
    queryFn: async () => {
      const r = await fetch(`/api/sessions/${sessionId}/attachments`);
      if (!r.ok) return [];
      const j = await r.json();
      return j.attachments ?? [];
    },
    enabled: !!sessionId,
    staleTime: 10_000,
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`/api/sessions/${sessionId}/attachments`, {
        method: "POST",
        body: fd,
      });
      if (!r.ok) {
        const err = (await r.json().catch(() => ({}))).error || `upload failed (${r.status})`;
        throw new Error(err);
      }
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["attachments", sessionId] });
    },
    onError: (e: Error) => toast.error(`Upload failed: ${e.message}`),
  });

  const remove = useMutation({
    mutationFn: async (aid: string) => {
      const r = await fetch(`/api/sessions/${sessionId}/attachments/${aid}`, { method: "DELETE" });
      if (!r.ok) throw new Error("delete failed");
      return r.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["attachments", sessionId] }),
    onError: (e: Error) => toast.error(e.message),
  });

  const handleFiles = (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) {
      upload.mutate(f);
    }
  };

  // Drag-and-drop on the entire bar
  const [dragOver, setDragOver] = React.useState(false);

  return (
    <div
      className={`mx-auto max-w-2xl ${(attachments?.length ?? 0) > 0 || dragOver ? "pb-2" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (disabled) return;
        handleFiles(e.dataTransfer.files);
      }}
    >
      {dragOver && (
        <div className="mb-2 rounded-md border border-dashed border-accent-cyan/60 bg-accent-cyan/5 px-3 py-3 text-center font-mono text-[10px] uppercase tracking-[.16em] text-accent-cyan">
          drop files to attach
        </div>
      )}
      {(attachments ?? []).length > 0 && (
        <ul className="mb-1.5 flex flex-wrap gap-1.5">
          {attachments!.map((a) => {
            const Icon = iconFor(a.mimeType);
            return (
              <li
                key={a.id}
                className="group flex items-center gap-1.5 rounded-md border border-line bg-bg-base/60 px-2 py-1"
              >
                <Icon className="h-3 w-3 text-accent-cyan" />
                <a
                  href={`/api/attachments/${a.id}/raw`}
                  target="_blank"
                  rel="noopener"
                  className="max-w-[180px] truncate text-[11px] text-text hover:underline"
                  title={`${a.filename} — open`}
                >
                  {a.filename}
                </a>
                <span className="font-mono text-[10px] tabular-nums text-text-dim">
                  {humanSize(a.sizeBytes)}
                </span>
                <button
                  type="button"
                  className="opacity-50 hover:opacity-100 hover:text-accent-red"
                  onClick={() => setPendingRemove(a)}
                  title="Remove"
                  aria-label="Remove attachment"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </li>
            );
          })}
          {upload.isPending && (
            <li className="flex items-center gap-1.5 rounded-md border border-accent-cyan/30 bg-accent-cyan/5 px-2 py-1 font-mono text-[10px] text-accent-cyan">
              <Loader2 className="h-3 w-3 animate-spin" /> uploading…
            </li>
          )}
        </ul>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          e.currentTarget.value = "";
        }}
      />
      <Button
        size="sm"
        variant="ghost"
        onClick={() => fileInputRef.current?.click()}
        disabled={disabled || upload.isPending}
        className="font-mono text-[10px] tracking-[.10em] text-text-muted"
        title="Attach files Compass can read — PDF, images, txt, md, csv, json (≤25MB)"
      >
        <Paperclip className="h-3 w-3" />
        Attach files
      </Button>
      <ConfirmDialog
        open={pendingRemove !== null}
        onOpenChange={(o) => { if (!o) setPendingRemove(null); }}
        title="Remove attachment?"
        description={pendingRemove ? `${pendingRemove.filename} will no longer be readable in this session.` : undefined}
        confirmLabel="Remove"
        onConfirm={() => { if (pendingRemove) remove.mutate(pendingRemove.id); }}
      />
    </div>
  );
}
