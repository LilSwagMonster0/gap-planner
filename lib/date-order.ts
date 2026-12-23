import { prisma } from "@/lib/db";

// Storyboard / tour / map order all read `orderIndex` (see lib/tour-runner.ts
// — orderIndex is the single source of truth for sequence). That means a city
// added late but dated early rendered at the end of the strip, which reads as
// "wrong order" even though the dates are right.
//
// Fix is at the data layer, not per-view: whenever a location's dates change,
// resequence its siblings so orderIndex agrees with chronology. Every consumer
// then agrees automatically, and drag-to-reorder still works (a drag writes
// orderIndex directly and is only overridden the next time dates move).
//
// Undated siblings are NOT shuffled to the end — they keep whatever slot they
// were manually dragged into. Only the DATED entries get re-sorted, and they
// get redistributed across the slots dated entries already occupied.

type Seq = {
  id: string;
  orderIndex: number;
  arrivalDate: Date | null;
  departureDate: Date | null;
};

function keyOf(r: Seq): number | null {
  const d = r.arrivalDate ?? r.departureDate;
  return d ? d.getTime() : null;
}

/** Pure ordering used by resequenceSiblingsByDate — exported for tests. */
export function sequenceByDate<T extends Seq>(rows: T[]): T[] {
  const current = [...rows].sort(
    (a, b) => a.orderIndex - b.orderIndex || a.id.localeCompare(b.id),
  );
  const slots: number[] = [];
  const dated: T[] = [];
  current.forEach((r, i) => {
    if (keyOf(r) != null) {
      slots.push(i);
      dated.push(r);
    }
  });
  dated.sort(
    (a, b) =>
      keyOf(a)! - keyOf(b)! ||
      (a.departureDate?.getTime() ?? 0) - (b.departureDate?.getTime() ?? 0) ||
      a.id.localeCompare(b.id),
  );
  const out = [...current];
  slots.forEach((slot, i) => { out[slot] = dated[i]; });
  return out;
}

/**
 * Rewrite orderIndex for every sibling at one level (top-level legs when
 * parentId is null, cities of one leg otherwise) so dated entries run in
 * chronological order. Returns how many rows actually moved.
 *
 * DROPPED rows are included so indices stay contiguous; they aren't rendered
 * anywhere, so their position is irrelevant.
 */
export async function resequenceSiblingsByDate(
  tripId: string,
  parentId: string | null,
): Promise<number> {
  const rows = await prisma.location.findMany({
    where: { tripId, parentId },
    select: { id: true, orderIndex: true, arrivalDate: true, departureDate: true },
  });
  if (rows.length < 2) return 0;
  const ordered = sequenceByDate(rows);
  const writes = ordered
    .map((r, i) => ({ id: r.id, i }))
    .filter(({ id, i }) => rows.find((r) => r.id === id)!.orderIndex !== i);
  if (writes.length === 0) return 0;
  await prisma.$transaction(
    writes.map(({ id, i }) =>
      prisma.location.update({ where: { id }, data: { orderIndex: i } }),
    ),
  );
  return writes.length;
}

/** Resequence the level a location lives on, given its id. */
export async function resequenceAroundLocation(locationId: string): Promise<number> {
  const loc = await prisma.location.findUnique({
    where: { id: locationId },
    select: { tripId: true, parentId: true },
  });
  if (!loc) return 0;
  return resequenceSiblingsByDate(loc.tripId, loc.parentId);
}
