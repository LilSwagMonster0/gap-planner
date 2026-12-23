import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { generateMemberToken, getTripContext } from "@/lib/active-trip";
import { sendTripInvite } from "@/lib/agents/email-bridge";
import { inviteUrl as buildInviteUrl } from "@/lib/public-url";
import { inviteOwnedMember, readOwnedMemberLink } from "@/lib/trip-collaboration";
import { readSolisBody, solisRoute } from "@/lib/solis-route";

type Ctx = { params: Promise<{ id: string }> };

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

// Members can only be listed/added by the owner. We refuse if the request
// arrives with a member cookie — a member can't see the full membership list
// or invite others on the owner's behalf.
async function ownerOnly(): Promise<NextResponse | null> {
  const ctx = await getTripContext();
  if (ctx.isMember) {
    return NextResponse.json({ error: "owner-only endpoint" }, { status: 403 });
  }
  return null;
}

export async function GET(req: Request, { params }: Ctx) {
  if (req.headers.has('authorization')) {
    const { id } = await params;
    return solisRoute(req, () => readOwnedMemberLink(id, Object.fromEntries(new URL(req.url).searchParams)));
  }
  if (new URL(req.url).searchParams.has('member_id')) return NextResponse.json({ error: 'An explicit Solis owner credential is required.' }, { status: 401 });
  const guard = await ownerOnly();
  if (guard) return guard;
  const { id } = await params;
  const trip = await prisma.trip.findUnique({ where: { id } });
  if (!trip) return NextResponse.json({ error: "trip not found" }, { status: 404 });
  const members = await prisma.tripMember.findMany({
    where: { tripId: id },
    orderBy: { addedAt: "asc" },
  });
  return NextResponse.json({ members });
}

// POST /api/trips/[id]/members  body: { email, fromName?, baseUrl? }
// Creates the member row, emails them the invite link, returns the member.
// The invite_url goes out to whatever PUBLIC_BASE_URL (or the caller's
// baseUrl override) points to — that's the URL members will bookmark.
export async function POST(req: Request, { params }: Ctx) {
  if (req.headers.has('authorization')) {
    const { id } = await params;
    return solisRoute(req, async () => inviteOwnedMember(id, await readSolisBody(req)));
  }
  const body = await req.json().catch(() => ({}));
  // A misconfigured Solis credential must never fall through to the email-sending legacy flow.
  if (body && typeof body === 'object' && 'expectedFingerprint' in body) return NextResponse.json({ error: 'An explicit Solis owner credential is required.' }, { status: 401 });
  const guard = await ownerOnly();
  if (guard) return guard;

  const { id } = await params;
  const email = String(body.email ?? "").trim().toLowerCase();
  const fromName = body.fromName ? String(body.fromName).slice(0, 80) : "the owner";

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "invalid email" }, { status: 422 });
  }

  const trip = await prisma.trip.findUnique({ where: { id } });
  if (!trip) return NextResponse.json({ error: "trip not found" }, { status: 404 });

  // Re-add same email = un-revoke + new token (rotates if compromised). This
  // is friendlier than a 409: easy way to refresh a stale link.
  const existing = await prisma.tripMember.findUnique({
    where: { tripId_email: { tripId: id, email } },
  });

  const token = generateMemberToken();
  const member = existing
    ? await prisma.tripMember.update({
        where: { id: existing.id },
        data: { token, revoked: false, lastSeenAt: null },
      })
    : await prisma.tripMember.create({
        data: { tripId: id, email, token },
      });

  // Public invite URL — buddies open this from their phone/laptop, so it
  // MUST be reachable from outside the owner's Mac. Server picks the URL;
  // client no longer passes window.location.origin (which was localhost).
  // See lib/public-url.ts for the resolution order.
  const inviteUrl = buildInviteUrl(token);

  // Send the invite email. We don't fail the request if email fails — the
  // owner can still copy the link manually. Surface the error in the response.
  const emailResult = await sendTripInvite({
    to: email,
    tripName: trip.name,
    inviteUrl,
    fromName,
  });

  return NextResponse.json(
    {
      member,
      inviteUrl,
      emailSent: emailResult.ok,
      emailError: emailResult.ok ? null : emailResult.error,
    },
    { status: existing ? 200 : 201 },
  );
}
