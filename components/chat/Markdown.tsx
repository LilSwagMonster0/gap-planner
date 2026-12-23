"use client";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Minimal in-house markdown for the Compass transcript — fenced code,
 * inline code, bold, bullet/numbered lists, small headings. Deliberately
 * tiny (no new deps): everything else renders as plain paragraphs. The
 * old raw ``` spill in the transcript was a credibility hole.
 */

export type Block =
  | { kind: "p"; text: string }
  | { kind: "fence"; lang: string; code: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "h"; text: string };

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let fence: { lang: string; code: string[] } | null = null;
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushPara = () => {
    if (para.length) { blocks.push({ kind: "p", text: para.join("\n") }); para = []; }
  };
  const flushList = () => {
    if (list) {
      blocks.push(list.ordered ? { kind: "ol", items: list.items } : { kind: "ul", items: list.items });
      list = null;
    }
  };

  for (const line of lines) {
    if (fence) {
      if (/^\s*```/.test(line)) { blocks.push({ kind: "fence", lang: fence.lang, code: fence.code.join("\n") }); fence = null; }
      else fence.code.push(line);
      continue;
    }
    const open = line.match(/^\s*```(\S*)\s*$/);
    if (open) { flushPara(); flushList(); fence = { lang: open[1] ?? "", code: [] }; continue; }

    const ul = line.match(/^\s*[-*]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const ordered = !!ol;
      if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [] }; }
      list.items.push((ul ?? ol)![1]);
      continue;
    }

    const h = line.match(/^\s*#{1,4}\s+(.*)$/);
    if (h) { flushPara(); flushList(); blocks.push({ kind: "h", text: h[1] }); continue; }

    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  // Unterminated fence (mid-stream): render what we have as a fence.
  if (fence) {
    const f = fence as { lang: string; code: string[] };
    blocks.push({ kind: "fence", lang: f.lang, code: f.code.join("\n") });
  }
  flushPara();
  flushList();
  return blocks;
}

/** Inline spans: `code` and **bold**. Order-safe single-pass tokenizer. */
export function renderInline(text: string): React.ReactNode {
  const out: React.ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("`")) {
      out.push(
        <code key={i++} className="rounded-sm border border-line bg-bg-raised px-1 py-px font-mono text-[0.85em] text-text">
          {tok.slice(1, -1)}
        </code>
      );
    } else {
      out.push(<strong key={i++} className="font-semibold text-text">{tok.slice(2, -2)}</strong>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Strip inline markers for plain-text checks (e.g. "does it end with ?"). */
export function plainText(text: string): string {
  return text.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`\n]+)`/g, "$1").trim();
}

const CARET = (
  <span
    aria-hidden
    className="chat-caret ml-0.5 inline-block h-[0.95em] w-[0.5em] translate-y-[0.12em] rounded-[1px] bg-accent-cyan/80"
  />
);

export function Blocks({ blocks, cursor = false, className }: { blocks: Block[]; cursor?: boolean; className?: string }) {
  const lastIdx = blocks.length - 1;
  return (
    <div className={cn("space-y-2 text-sm leading-relaxed text-text", className)}>
      {blocks.map((b, i) => {
        const tail = cursor && i === lastIdx;
        switch (b.kind) {
          case "h":
            return (
              <p key={i} className="text-label pt-1 text-text-muted">
                {renderInline(b.text)}{tail && CARET}
              </p>
            );
          case "fence":
            return (
              <React.Fragment key={i}>
                <pre className="overflow-x-auto rounded-md border border-line bg-bg-raised px-3 py-2 font-mono text-xs leading-relaxed text-text-muted">
                  {b.code}
                </pre>
                {tail && <p className="leading-none">{CARET}</p>}
              </React.Fragment>
            );
          case "ul":
          case "ol":
            return (
              <ul key={i} className="space-y-1">
                {b.items.map((item, j) => (
                  <li key={j} className="flex gap-2">
                    <span className="mt-px shrink-0 select-none font-mono text-xs text-text-dim">
                      {b.kind === "ol" ? `${j + 1}.` : "·"}
                    </span>
                    <span className="min-w-0 flex-1">
                      {renderInline(item)}
                      {tail && j === b.items.length - 1 && CARET}
                    </span>
                  </li>
                ))}
              </ul>
            );
          default:
            return (
              <p key={i} className="whitespace-pre-wrap">
                {renderInline(b.text)}{tail && CARET}
              </p>
            );
        }
      })}
      {cursor && blocks.length === 0 && <p className="leading-none">{CARET}</p>}
    </div>
  );
}

export function Markdown({ content, cursor, className }: { content: string; cursor?: boolean; className?: string }) {
  const blocks = React.useMemo(() => parseBlocks(content), [content]);
  return <Blocks blocks={blocks} cursor={cursor} className={className} />;
}
