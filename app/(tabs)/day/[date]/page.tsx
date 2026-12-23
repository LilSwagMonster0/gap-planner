import { notFound } from "next/navigation";
import { parseDayParam } from "@/lib/calendar-events";
import { DayPageClient } from "./DayPageClient";

// /day/YYYY-MM-DD — full-canvas day deep-dive. Server component validates
// the URL param then hands off to the client. No data fetching here so the
// page is cache-friendly; TanStack Query in the client owns SWR.
export default async function DayPage({ params }: { params: Promise<{ date: string }> }) {
  const { date: dateStr } = await params;
  const date = parseDayParam(dateStr);
  if (!date) notFound();
  return <DayPageClient dateStr={dateStr} />;
}
