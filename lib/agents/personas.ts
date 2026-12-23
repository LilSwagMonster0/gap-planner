// Shared role loader for the Compass / Scout / Sky agents.
//
// By default the app uses the personas compiled into the code (the *_INLINE
// constants in prompts.ts / sky-agent.ts). If you point SUPERBRAIN_ROOT at a
// directory that contains agents/personas/<name>.md (and optionally
// brain/kernel.md), those files override the compiled-in copies — handy for
// iterating on prompts without a rebuild. With SUPERBRAIN_ROOT unset,
// loadPersona()/loadKernel() return "" and the callers use their fallbacks.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { releaseRoot, requireNew } from "../newRoots";

// Resolved lazily (not at import time) so the app loads with no persona dir.
function personasDir(): string {
  const root = releaseRoot();
  return root ? join(root, "agents", "personas") : "";
}

// Module-level cache: name → content.
const cache: Map<string, string> = new Map();

export function personaOverlaysEnabled(): boolean {
  if (["1", "true", "yes", "on"].includes((process.env.SOL_FLAGS_OFF || "").trim().toLowerCase())) return false;
  try {
    const data = requireNew(process.env.SOL_DATA_DIR, "SOL_DATA_DIR");
    return JSON.parse(readFileSync(join(data, "flags.json"), "utf-8"))?.flags?.["core.persona_overlays"] === true;
  } catch {
    return false;
  }
}

export function validateOverlay(text: string): string {
  const sections: string[] = [];
  const forbidden = /\b(voice|tone|personality|persona|identity|style)\b|\byou(?: are|'re|’re| sound| speak| write)\b|\bact as\b|\byour name\b|\b(?:be|sound) (?:terse|warm|friendly|sarcastic|concise|casual)\b|\b(?:speak|write|reply|respond) (?:as|like|in the style)\b/i;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (line.startsWith("## ")) {
      const section = line.slice(3);
      if (!["Focus", "Tools", "Rules"].includes(section) || sections.includes(section)) throw new Error("Invalid overlay section");
      sections.push(section);
    } else if (!sections.length || !line.startsWith("- ") || forbidden.test(line)) {
      throw new Error("Overlay contains identity/voice or unsupported prose");
    }
  }
  if (sections.join(",") !== "Focus,Tools,Rules" || text.length > 24000) throw new Error("Incomplete overlay");
  return text;
}

/** The brain kernel, if SUPERBRAIN_ROOT provides one; "" otherwise. */
export function loadKernel(): string {
  const dir = personasDir();
  if (!dir) return "";
  try {
    const text = readFileSync(join(dir, "..", "..", "brain", "kernel.md"), "utf-8");
    return text.trim() ? text : "";
  } catch {
    return "";
  }
}

export function personasDirPath(): string {
  return personasDir();
}

export function loadPersona(name: string): string {
  const dir = personasDir();
  if (!dir) return ""; // no override dir — caller uses its compiled-in fallback

  if (personaOverlaysEnabled()) {
    try {
      if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error("Invalid role");
      return validateOverlay(readFileSync(join(dir, "overlays", `${name}.md`), "utf-8"));
    } catch {
      // Nonempty so callers cannot fall back to an inline alternate identity.
      return "## Focus\n- Role instructions unavailable; use only the current request.\n\n## Tools\n- No additional tool authority.\n\n## Rules\n- Follow the kernel and existing approval boundaries.\n";
    }
  }
  if (!name) return "";
  const hit = cache.get(name);
  if (hit !== undefined) return hit;
  const path = join(dir, `${name}.md`);
  try {
    const text = readFileSync(path, "utf-8");
    cache.set(name, text);
    return text;
  } catch (e: unknown) {
    const code = (e as { code?: string })?.code;
    if (code !== "ENOENT") {
      console.warn(`[personas] persona "${name}" load failed:`, e instanceof Error ? e.message : e);
    }
    cache.set(name, "");
    return "";
  }
}

export function personaSummary(name: string): string {
  const text = loadPersona(name);
  if (!text) return `persona ${name}: (empty)`;
  const lines = text.split(/\r?\n/).length;
  return `persona ${name}: ${lines} lines, ${text.length} chars`;
}
