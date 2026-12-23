import { prisma } from "@/lib/db";
import { getActiveTrip } from "@/lib/active-trip";

// Memory namespaces:
//   user              → preferences, hard constraints (lifetime, every trip)
//   trip              → facts about THE CURRENT trip — internally stored as
//                       "trip:<activeTripId>" so each trip has its own
//                       isolated bucket. Compass still asks for "trip"; the
//                       resolver below maps it. Old "trip" rows from before
//                       multi-trip are migrated by the same routine.
//   session:<id>      → ephemeral, scoped to one ChatSession
//
// loadCompassContext takes a sessionId and resolves "trip" against the
// active trip at call time. Same applies to read/write/list — the
// public API of this module preserves the simple namespace name.

async function resolveNamespace(namespace: string): Promise<string> {
  if (namespace === "trip") {
    const trip = await getActiveTrip();
    return `trip:${trip.id}`;
  }
  return namespace;
}

export async function readMemory(namespace: string, key: string): Promise<unknown | null> {
  const ns = await resolveNamespace(namespace);
  const m = await prisma.memory.findUnique({
    where: { namespace_key: { namespace: ns, key } },
  });
  if (!m) return null;
  try { return JSON.parse(m.value); } catch { return null; }
}

export async function writeMemory(namespace: string, key: string, value: unknown): Promise<void> {
  const ns = await resolveNamespace(namespace);
  const v = JSON.stringify(value);
  await prisma.memory.upsert({
    where: { namespace_key: { namespace: ns, key } },
    update: { value: v },
    create: { namespace: ns, key, value: v },
  });
}

export async function listMemory(namespace: string): Promise<Array<{ key: string; value: unknown }>> {
  const ns = await resolveNamespace(namespace);
  const rows = await prisma.memory.findMany({ where: { namespace: ns } });
  return rows.map((r) => {
    let parsed: unknown = r.value;
    try { parsed = JSON.parse(r.value); } catch { /* keep raw */ }
    return { key: r.key, value: parsed };
  });
}

export async function loadCompassContext(
  sessionId: string,
  opts?: { includeUser?: boolean },
): Promise<string> {
  // The `user` namespace is the owner's lifetime preferences + hard constraints
  // and is OWNER-PRIVATE. Owner (the owner) turns load it; member (co-pilot)
  // turns must NOT, or a friend the owner invited to help plan would see his
  // personal prefs/constraints. Members still get trip + session context here,
  // plus their own `member:<email>` bucket (loaded via loadMemberContext).
  // Default = owner behavior so existing callers are unaffected.
  const includeUser = opts?.includeUser !== false;
  // resolveNamespace handles "trip" → "trip:<activeTripId>" so we just pass
  // "trip" through and the right bucket gets read.
  const [u, t, s] = await Promise.all([
    includeUser ? listMemory("user") : Promise.resolve<Array<{ key: string; value: unknown }>>([]),
    listMemory("trip"),
    listMemory(`session:${sessionId}`),
  ]);
  const fmt = (label: string, items: Array<{ key: string; value: unknown }>) =>
    items.length === 0 ? "" : `[${label}]\n${items.map((i) => `${i.key}: ${JSON.stringify(i.value)}`).join("\n")}`;
  return [
    fmt("USER", u),
    fmt("TRIP", t),
    fmt("SESSION", s),
  ].filter(Boolean).join("\n\n");
}

// Per-person memory for trip co-pilots (friends who joined via invite link).
// Keyed by their email under the `member:<email>` namespace so Compass
// remembers each person across sessions without bleeding into the owner's
// `user` memory. resolveNamespace passes `member:*` through untouched.
export async function loadMemberContext(email: string): Promise<string> {
  if (!email) return "";
  const items = await listMemory(`member:${email.toLowerCase()}`);
  if (items.length === 0) return "";
  return `[ABOUT THIS PERSON — ${email}]\n${items
    .map((i) => `${i.key}: ${JSON.stringify(i.value)}`)
    .join("\n")}`;
}
