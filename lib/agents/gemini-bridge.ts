// Next.js → Gemini bridge (skiesfix, 2026-10-12).
//
// Spawns agents/gemini_spawn.py the same way cli-runner spawns the Claude CLI:
// shared env (GEMINI_API_KEY propagates), subprocess, capture stdout. This is
// the "brain" side of Sky's flight team — Gemini composes cheaper itinerary
// permutations over REAL priced legs. It is NEVER an eye; its numbers are
// never trusted as fares (the team re-prices everything through FlightEyes).
//
// Auth reality (verified 2026-10-12): the .env GEMINI_API_KEY is a PAID key
// whose credits are depleted (HTTP 402), and gemini-cli has no OAuth login, so
// live calls currently fail. geminiAvailable() reports whether *some* auth is
// configured; a depleted-credit 402 only surfaces at call time and is caught
// by the caller's try/catch, which falls back to eye-verified prices with no
// narrative. Restore Gemini (add credits OR a one-time `gemini` OAuth login on
// the Mini) and the brain lights up with no code change.

import { spawn } from "node:child_process";
import os from "node:os";
import { releaseRoot, requireNew } from "../newRoots";

// Mirror gemini_spawn.MODEL_LONG (1M context, the routing-brain model).
const MODEL_LONG = "gemini-3.7-flash";

/** Is Gemini auth *configured* (key or OAuth creds present)? Does not prove the
 * key has credits — a depleted key still reports true here and fails at call. */
export function geminiAvailable(): boolean {
  if ((process.env.GEMINI_API_KEY || "").trim()) return true;
  // p1-apps: Google credentials come only from the NEW credential bundle (env), never
  // ~/.gemini/oauth_creds.json; without GEMINI_API_KEY the callers fall back to Claude.
  return false;
}

function pythonBin(): string {
  // p1-apps: the NEW interpreter is an explicit binding (GAP_PYTHON); never an OLD venv.
  return requireNew(process.env.GAP_PYTHON, "GAP_PYTHON");
}

/**
 * Run one headless Gemini call via gemini_spawn.py. Resolves with the response
 * text; rejects on auth failure / depleted credits / timeout so the caller can
 * fall back. Run with -I (isolated) so a stray cwd module can't hijack imports.
 */
export function runGeminiAgent(
  prompt: string,
  opts: { timeoutMs?: number; model?: string } = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return new Promise((resolve, reject) => {
    const env = { ...process.env } as NodeJS.ProcessEnv;
    if (!env.HOME) env.HOME = os.homedir();
    env.PATH = `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${env.PATH || ""}`;

    // Call the module's run_gemini via a tiny -c driver so we control the model
    // pin and timeout explicitly (gemini_spawn's __main__ uses MODEL_BULK).
    // -I drops PYTHONPATH, so the driver puts the release root on sys.path itself.
    const rootFix = `sys.path.insert(0, ${JSON.stringify(releaseRoot())}); `;
    const driver =
      "import sys; sys.argv=['g']; " + rootFix +
      "from agents.gemini_spawn import run_gemini, MODEL_LONG; " +
      "print(run_gemini(sys.stdin.read(), MODEL_LONG, timeout=" +
      String(Math.ceil(timeoutMs / 1000)) + "))";

    const proc = spawn(pythonBin(), ["-I", "-c", driver], {
      env,
      cwd: releaseRoot(),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let out = "";
    let err = "";
    const watchdog = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      reject(new Error(`gemini timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (c: string) => { out += c; });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (c: string) => { err += c; if (err.length > 4000) err = err.slice(-4000); });
    proc.on("error", (e) => { clearTimeout(watchdog); reject(e); });
    proc.on("close", (code) => {
      clearTimeout(watchdog);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim().slice(0, 400) || `gemini exited ${code}`));
    });

    proc.stdin.write(prompt);
    proc.stdin.end();
  });
}
