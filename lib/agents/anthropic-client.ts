// Centralized auth resolution for the agent stack.
//
// POLICY (the owner's standing rule): NEVER bill the Anthropic API. All
// Anthropic calls route through the Claude Code CLI, which is paid for by
// his $200/mo Claude Pro Max subscription. The SDK path that consumed
// `ANTHROPIC_API_KEY` is intentionally disabled — even if a key is present
// in the environment we will ignore it and use the CLI instead. If the CLI
// isn't installed, agents return "unavailable" rather than silently falling
// back to API billing.
//
// Compass → CLI (runCompassCLI in compass.ts).
// Scout    → CLI (runScoutCLI in scout.ts).
// Sky      → deterministic pipeline (no Anthropic calls at all — uses
//            SerpAPI / Duffel / Tavily / haversine fallback).

import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export type AuthMode = "sdk" | "cli" | "unavailable";

export interface AuthStatus {
  mode: AuthMode;
  source?: "process" | "app-env" | "shared-env" | "claude-cli";
  message: string;
  instructions?: string;
}

let _cached: AuthStatus | null = null;

function detectClaudeCli(): string | null {
  // Standard install paths on macOS + Linux
  const candidates = [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    path.join(os.homedir(), ".local", "bin", "claude"),
  ];
  for (const p of candidates) {
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}

export function resolveAuth(): AuthStatus {
  if (_cached) return _cached;

  // Explicit warning if a key is present in the environment — we won't use
  // it, but the operator should know it's being ignored (helps avoid the
  // surprise of "I set the key, why isn't anything getting faster").
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim()) {
    // eslint-disable-next-line no-console
    console.warn(
      "[agents] ANTHROPIC_API_KEY detected but IGNORED. Per policy, all " +
      "Anthropic calls route through the Claude Code CLI (Pro Max " +
      "subscription). Unset the key to silence this warning.",
    );
  }

  const cli = detectClaudeCli();
  if (cli) {
    _cached = {
      mode: "cli",
      source: "claude-cli",
      message: "Compass / Scout running via Claude Code CLI subprocess (Pro Max subscription).",
    };
    return _cached;
  }

  _cached = {
    mode: "unavailable",
    message: "Claude Code CLI not installed — agents disabled (no API fallback per policy).",
    instructions:
      "Install the Claude Code CLI: `brew install anthropic/claude/claude` " +
      "or see https://docs.anthropic.com/claude/docs/cli. API-key fallback " +
      "is intentionally disabled to keep spend on the Pro Max subscription.",
  };
  return _cached;
}

// Kept for type compatibility with anything that imports it, but it always
// throws now. The agent code paths that called this have been redirected
// to the CLI runner. If anything still calls this, it's a bug worth
// surfacing loudly rather than silently billing the API.
export function getAnthropicSDK(): Anthropic {
  throw new Error(
    "Anthropic SDK is disabled — all agent calls must route through the " +
    "Claude Code CLI. If you see this error, the caller bypassed the auth " +
    "gate; fix the caller to use the CLI path."
  );
}

export function getClaudeBin(): string {
  const cli = detectClaudeCli();
  if (!cli) throw new Error("Claude Code CLI not found");
  return cli;
}
