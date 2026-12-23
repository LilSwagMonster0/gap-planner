import { redirect } from "next/navigation";

// /today → /day/YYYY-MM-DD for whatever today is. Saves the user typing
// the date and gives Compass a stable "open today" link to surface.
//
// force-dynamic is load-bearing: `new Date()` in a server component is
// evaluated at PRERENDER time under `next build`, so without this the route
// would be frozen to the build date and redirect there forever. Invisible
// under `next dev` (which re-runs per request) — a prod-only trap.
export const dynamic = "force-dynamic";

export default function TodayRedirect() {
  const d = new Date();
  const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  redirect(`/day/${k}`);
}
