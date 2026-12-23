import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/agents/anthropic-client";

export async function GET() {
  const auth = resolveAuth();
  return NextResponse.json({
    ok: auth.mode !== "unavailable",
    mode: auth.mode,
    source: auth.source ?? null,
    message: auth.message,
    instructions: auth.instructions ?? null,
  });
}
