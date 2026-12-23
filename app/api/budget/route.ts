import { NextResponse } from "next/server";
import { computeBudget, type BudgetMode } from "@/lib/budget";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const m = (url.searchParams.get("mode") || "predict").toLowerCase();
  const mode: BudgetMode =
    m === "known" ? "known" : m === "full_predict" || m === "full" ? "full_predict" : "predict";
  // Optional ?legs=id1,id2 to scope the budget to specific top-level legs.
  const legsParam = url.searchParams.get("legs");
  const legIds = legsParam
    ? legsParam.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;
  const result = await computeBudget(mode, { legIds });
  return NextResponse.json(result);
}
