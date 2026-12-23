import { NextResponse } from "next/server";
import { getTripContext } from "@/lib/active-trip";

// Lightweight endpoint the client uses to decide whether to show the trip
// selector + manage button. Members see only their trip; owner sees all.
export async function GET() {
  const ctx = await getTripContext();
  return NextResponse.json({
    mode: ctx.isMember ? "member" : "owner",
    tripId: ctx.trip.id,
    tripName: ctx.trip.name,
    memberEmail: ctx.memberEmail,
  });
}
