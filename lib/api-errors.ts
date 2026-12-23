// Centralized error response shaping for API routes.
//
// Without this, Zod validation throws and Prisma `record-not-found` (P2025)
// errors bubble to Next's default handler — which returns HTTP 500 with an
// empty body. The UI gets nothing useful to show. This wrapper turns those
// into proper JSON 4xx responses.
//
// Usage:
//   export const POST = withApiErrors(async (req) => {
//     const data = Schema.parse(await req.json());
//     ...
//     return NextResponse.json(...);
//   });

import { NextResponse } from "next/server";
import { ZodError } from "zod";

type Handler<Args extends any[]> = (...args: Args) => Promise<Response>;

export function withApiErrors<Args extends any[]>(handler: Handler<Args>): Handler<Args> {
  return async (...args: Args): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (e: any) {
      // Zod validation
      if (e instanceof ZodError) {
        return NextResponse.json(
          {
            error: "Invalid request",
            issues: e.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
              code: i.code,
            })),
          },
          { status: 400 },
        );
      }
      // Prisma record-not-found
      if (e?.code === "P2025") {
        return NextResponse.json({ error: "Record not found" }, { status: 404 });
      }
      // Prisma unique constraint
      if (e?.code === "P2002") {
        return NextResponse.json({ error: "Duplicate value", target: e.meta?.target }, { status: 409 });
      }
      // SyntaxError from JSON.parse on malformed body
      if (e instanceof SyntaxError && /JSON/i.test(e.message)) {
        return NextResponse.json({ error: "Malformed JSON in request body" }, { status: 400 });
      }
      // Explicit { status, message } shape (used by some legacy throws)
      if (typeof e?.status === "number") {
        return NextResponse.json({ error: e.message || "Error" }, { status: e.status });
      }
      // Unknown — log + 500 with a body so the UI can show *something*.
      console.error("[api-error]", e);
      return NextResponse.json(
        { error: e?.message ? String(e.message).slice(0, 240) : "Internal server error" },
        { status: 500 },
      );
    }
  };
}
