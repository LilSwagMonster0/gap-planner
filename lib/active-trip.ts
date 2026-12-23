import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { prisma } from "@/lib/db";
import type { Trip, TripMember } from "@prisma/client";
import { activeMember, MemberAccessDenied } from "@/lib/member-access";

// Active trip is stored in the Memory table so it survives restarts and is
// shared across all clients/agents hitting this database. Single-owner app —
// one "active" pointer for the whole instance.
//
// MEMBER MODE: if the visitor has a `gp_member` cookie pointing to a valid
// (non-revoked) TripMember row, that overrides the owner's active-trip and
// locks the visitor to a single trip with edit access. The cookie is set by
// the /join/[token] route after they click the invite link.
const NAMESPACE = "app";
const KEY = "activeTripId";
export const MEMBER_COOKIE = "gp_member";

// Stable id used when the very first trip is auto-created.
const SINGLETON_TRIP_ID = "main";

// Only the explicit owner-authenticated Solis chat route enters this context.
// Async work started inside it inherits the selected trip, without moving the
// owner's persistent active pointer or changing ordinary member-cookie checks.
const ownerTripScope = new AsyncLocalStorage<string>();
export async function withOwnerTrip<T>(tripId: string, work: () => Promise<T>): Promise<T> {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(tripId)) throw new Error('Invalid scoped trip ID.');
  const current = ownerTripScope.getStore();
  if (current && current !== tripId) throw new Error('A scoped run cannot switch trips.');
  if (!await prisma.trip.findUnique({ where: { id: tripId } })) throw new Error('The selected trip is no longer available.');
  return ownerTripScope.run(tripId, work);
}

async function readActiveId(): Promise<string | null> {
  const row = await prisma.memory.findUnique({
    where: { namespace_key: { namespace: NAMESPACE, key: KEY } },
  });
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value);
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeActiveId(id: string): Promise<void> {
  await prisma.memory.upsert({
    where: { namespace_key: { namespace: NAMESPACE, key: KEY } },
    create: { namespace: NAMESPACE, key: KEY, value: JSON.stringify(id) },
    update: { value: JSON.stringify(id) },
  });
}

async function readMemberFromCookie(): Promise<TripMember | null> {
  let token: string | undefined;
  try {
    const store = await cookies();
    token = store.get(MEMBER_COOKIE)?.value;
  } catch {
    // Build/non-request contexts have no visitor cookie. Source failures below
    // must propagate; a presented member credential must never become owner.
    return null;
  }
  if (!token) return null;
  const member = await activeMember(token);
  if (!member) throw new MemberAccessDenied('Member access has been removed or the link has changed.');
  return member;
}

export interface TripContext {
  trip: Trip;
  /** true = visitor is a member of this trip via invite cookie; selector
   *  must be locked. false = owner / no member cookie. Invalid cookies fail closed. */
  isMember: boolean;
  memberEmail: string | null;
  memberId: string | null;
}

export async function getTripContext(): Promise<TripContext> {
  const scopedId = ownerTripScope.getStore();
  if (scopedId) {
    const trip = await prisma.trip.findUnique({ where: { id: scopedId } });
    if (!trip) throw new Error('The selected trip is no longer available.');
    return { trip, isMember: false, memberEmail: null, memberId: null };
  }
  const member = await readMemberFromCookie();
  if (member) {
    const trip = await prisma.trip.findUnique({ where: { id: member.tripId } });
    if (trip) {
      // Touch lastSeenAt opportunistically. Best-effort; failures here must
      // never break the request.
      prisma.tripMember
        .update({ where: { id: member.id }, data: { lastSeenAt: new Date() } })
        .catch(() => {});
      return {
        trip,
        isMember: true,
        memberEmail: member.email,
        memberId: member.id,
      };
    }
    throw new MemberAccessDenied('This member trip is no longer available.');
  }
  return {
    trip: await resolveOwnerTrip(),
    isMember: false,
    memberEmail: null,
    memberId: null,
  };
}

async function resolveOwnerTrip(): Promise<Trip> {
  const storedId = await readActiveId();
  if (storedId) {
    const found = await prisma.trip.findUnique({ where: { id: storedId } });
    if (found) return found;
  }
  const oldest = await prisma.trip.findFirst({ orderBy: { id: "asc" } });
  if (oldest) {
    await writeActiveId(oldest.id);
    return oldest;
  }
  const created = await prisma.trip.upsert({
    where: { id: SINGLETON_TRIP_ID },
    create: {
      id: SINGLETON_TRIP_ID,
      startDate: new Date("2026-08-01"),
      endDate: new Date("2027-08-15"),
    },
    update: {},
  });
  await writeActiveId(created.id);
  return created;
}

// Most call-sites don't care about the member/owner distinction — they just
// want the trip to filter their queries by. They still get the right answer
// here because getTripContext respects the cookie.
export async function getActiveTrip(): Promise<Trip> {
  const { trip } = await getTripContext();
  return trip;
}

export async function setActiveTrip(id: string): Promise<Trip> {
  if (ownerTripScope.getStore()) throw new Error('A scoped run cannot change the owner’s active trip.');
  const trip = await prisma.trip.findUnique({ where: { id } });
  if (!trip) throw new Error(`Trip not found: ${id}`);
  await writeActiveId(id);
  return trip;
}

export async function listTrips(): Promise<Trip[]> {
  return prisma.trip.findMany({ orderBy: { startDate: "asc" } });
}

// Cryptographically-random URL-safe token. 24 bytes → 32 chars base64url.
// Plenty of entropy (~10^57) to make guessing impossible.
export function generateMemberToken(): string {
  return randomBytes(24).toString("base64url");
}
