import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { EdgeStatus, LocationStatus, Priority, TaskCategory, TaskStatus, TransitOptionSchema } from '@/lib/types';
import { normalizePickTaskTitle, pickTaskFields } from '@/lib/pick-task';

type Database = Prisma.TransactionClient;
const identity = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const text = z.string().max(50_000), title = z.string().trim().min(1).max(500);
const date = z.string().refine(value => {
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const [year, month, day] = value.slice(0, 10).split('-').map(Number), calendar = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day;
}, 'Use a valid ISO date or a timestamp with an explicit zone.');
const money = z.number().finite().nonnegative().nullable();
const tripFields = z.object({ name: title, startDate: date, endDate: date, budgetUsd: money.optional(), notes: text.nullable().optional(), seedNotes: text.nullable().optional() }).strict();
const locationFields = z.object({ name: title, countryCode: z.string().regex(/^[A-Z]{2}$/), lat: z.number().finite().min(-90).max(90), lng: z.number().finite().min(-180).max(180), parentId: identity.nullable().optional(), arrivalDate: date.nullable().optional(), departureDate: date.nullable().optional(), orderIndex: z.number().int().nonnegative().optional(), status: z.enum(LocationStatus).optional(), description: text.nullable().optional(), predictedLodgingUsdPerNight: money.optional(), predictedDailyUsd: money.optional(), actualLodgingUsd: money.optional(), actualDailyUsd: money.optional() }).strict();
const taskFields = z.object({ title, category: z.enum(TaskCategory), notes: text.nullable().optional(), priority: z.enum(Priority).optional(), status: z.enum(TaskStatus).optional(), dueDate: date.nullable().optional(), locationId: identity.nullable().optional(), costEstimateUsd: money.optional(), actualCostUsd: money.optional() }).strict();
const edgeFields = z.object({ fromLocationId: identity, toLocationId: identity, modes: z.array(TransitOptionSchema.strict()).max(100), preferredMode: z.string().max(30).nullable().optional(), bookingStatus: z.enum(EdgeStatus).optional(), bookedCostUsd: money.optional() }).strict();
const webURL = z.string().url().refine(value => ['http:', 'https:'].includes(new URL(value).protocol), 'Use an HTTP or HTTPS source URL.');
const pickFields = z.object({ title, kind: z.enum(['STAY', 'TRANSIT', 'FOOD', 'ACTIVITY']), url: webURL, locationId: identity.nullable().optional(), summary: text.nullable().optional(), photoUrl: webURL.nullable().optional(), priceUsd: money.optional(), source: z.string().max(300).nullable().optional(), archived: z.boolean().optional() }).strict();
export const createTripInput = tripFields.extend({ id: identity.optional() }).strict();
const changeInput = z.object({ collection: z.enum(['trip', 'locations', 'tasks', 'edges', 'picks', 'insights']), operation: z.enum(['create', 'update', 'delete', 'promote', 'deduplicate']), recordId: identity.optional(), expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/), fields: z.record(z.unknown()).default({}) }).strict();

export class TripConflict extends Error { status = 409; }
export class TripInvalid extends Error { status = 422; }
export class TripMissing extends Error { status = 404; }
function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, plain(item)]));
  return value;
}
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(plain(value))).digest('hex');
function dates<T extends Record<string, unknown>>(value: T, fields: string[]): Record<string, unknown> {
  const result: Record<string, unknown> = { ...value };
  for (const field of fields) if (typeof result[field] === 'string') result[field] = new Date(result[field] as string);
  return result;
}
function orderedDates(first: unknown, last: unknown) { if (first && last && new Date(String(first)) > new Date(String(last))) throw new TripInvalid('The end date must follow the start date.'); }

export async function snapshot(database: Database, id: string) {
  const trip = await database.trip.findUnique({ where: { id } });
  if (!trip) throw new TripMissing('Trip not found.');
  const [locations, tasks, edges, picks, memberRows, insights] = await Promise.all([
    database.location.findMany({ where: { tripId: id }, orderBy: { id: 'asc' } }),
    database.task.findMany({ where: { tripId: id }, orderBy: { id: 'asc' }, include: { assignments: { orderBy: { id: 'asc' } } } }),
    database.edge.findMany({ where: { tripId: id }, orderBy: { id: 'asc' } }),
    database.pick.findMany({ where: { tripId: id }, orderBy: { id: 'asc' } }),
    database.tripMember.findMany({ where: { tripId: id }, orderBy: { id: 'asc' }, select: { id: true, email: true, role: true, revoked: true, addedAt: true, token: true } }),
    database.insight.findMany({ where: { tripId: id }, orderBy: { id: 'asc' } }),
  ]);
  // A token rotation must invalidate an old review without exposing invite secrets.
  const members = memberRows.map(({ token, ...member }) => ({ ...member, accessRevision: fingerprint([member, token]) }));
  const graph = { trip, locations, tasks, edges, picks, members, insights };
  return { ...graph, fingerprint: fingerprint(graph), observedAt: Date.now(), scope: { tripId: id, activeTripChanged: false } };
}

export async function listScopedTrips() { return { trips: await prisma.trip.findMany({ orderBy: [{ startDate: 'asc' }, { id: 'asc' }] }), observedAt: Date.now(), activeTripChanged: false }; }
export async function readScopedTrip(id: string) {
  identity.parse(id);
  return prisma.$transaction(async tx => {
    const graph = await snapshot(tx, id);
    const history = await tx.memory.findMany({ where: { namespace: `solis.history.${id}` }, orderBy: { updatedAt: 'desc' }, take: 50 });
    return { ...graph, history: history.map(row => ({ id: row.key, at: row.updatedAt, ...JSON.parse(row.value) as Record<string, unknown> })), historyCoverage: 'Last 50 changes made through the Solis trip API.' };
  });
}
export async function createScopedTrip(input: unknown) {
  const parsed = createTripInput.parse(input), id = parsed.id ?? randomUUID();
  orderedDates(parsed.startDate, parsed.endDate);
  return prisma.$transaction(async tx => {
    if (await tx.trip.findUnique({ where: { id } })) throw new TripConflict('This trip ID already exists. Inspect the saved trip before retrying.');
    await tx.trip.create({ data: { ...dates(parsed, ['startDate', 'endDate']), id } as Prisma.TripUncheckedCreateInput });
    return snapshot(tx, id);
  });
}

export async function changeScopedTrip(tripId: string, input: unknown) {
  identity.parse(tripId);
  const change = changeInput.parse(input);
  if (['promote', 'deduplicate'].includes(change.operation) && change.collection !== 'picks') throw new TripInvalid('Only saved picks support promotion or duplicate review.');
  if (change.collection === 'insights' && change.operation !== 'update') throw new TripInvalid('Insights support recoverable dismissal updates only.');
  return prisma.$transaction(async tx => {
    const before = await snapshot(tx, tripId);
    if (change.operation === 'update' && !Object.keys(change.fields).length) throw new TripInvalid('Choose at least one field to update.');
    if (before.fingerprint !== change.expectedFingerprint) throw new TripConflict('The trip changed after review. Refresh and compare before approving a new action.');
    const location = (id: string | null | undefined) => { if (id && !before.locations.some(row => row.id === id)) throw new TripInvalid('The selected location belongs to another trip or no longer exists.'); };
    const recordId = change.recordId ?? (change.operation === 'create' ? randomUUID() : change.collection === 'trip' ? tripId : '');
    if (change.collection !== 'trip' && !recordId) throw new TripInvalid('The exact source record ID is required.');
    let affected: unknown;
    if (change.collection === 'trip') {
      if (change.operation !== 'update' || (change.recordId && change.recordId !== tripId)) throw new TripInvalid('Trip metadata changes require update on this exact trip.');
      const patch = tripFields.partial().parse(change.fields), proposed = { ...before.trip, ...patch };
      orderedDates(proposed.startDate, proposed.endDate);
      affected = await tx.trip.update({ where: { id: tripId }, data: dates(patch, ['startDate', 'endDate']) as Prisma.TripUpdateInput });
    } else if (change.collection === 'tasks') {
      const existing = before.tasks.find(row => row.id === recordId);
      if (change.operation !== 'create' && !existing) throw new TripMissing('Task not found in this trip.');
      if (change.operation === 'delete') {
        if (Object.keys(change.fields).length) throw new TripInvalid('Task deletion accepts no fields.');
        await tx.pick.updateMany({ where: { tripId, taskId: recordId }, data: { taskId: null } });
        affected = await tx.task.delete({ where: { id: recordId } });
      } else {
        const parsed = (change.operation === 'create' ? taskFields : taskFields.partial()).parse(change.fields); location(parsed.locationId);
        const data = dates(parsed, ['dueDate']);
        affected = change.operation === 'create' ? await tx.task.create({ data: { ...data, id: recordId, tripId } as Prisma.TaskUncheckedCreateInput }) : await tx.task.update({ where: { id: recordId }, data: data as Prisma.TaskUncheckedUpdateInput });
      }
    } else if (change.collection === 'locations') {
      const existing = before.locations.find(row => row.id === recordId);
      if (change.operation !== 'create' && !existing) throw new TripMissing('Location not found in this trip.');
      if (change.operation === 'delete') {
        const options = z.object({ includeChildren: z.literal(true) }).strict().parse(change.fields);
        const ids = new Set([recordId!]); let grew = true;
        while (grew) { grew = false; for (const row of before.locations) if (row.parentId && ids.has(row.parentId) && !ids.has(row.id)) { ids.add(row.id); grew = true; } }
        const all = [...ids];
        await tx.edge.deleteMany({ where: { tripId, OR: [{ fromLocationId: { in: all } }, { toLocationId: { in: all } }] } });
        await tx.pick.updateMany({ where: { tripId, locationId: { in: all } }, data: { locationId: null } });
        await tx.task.updateMany({ where: { tripId, locationId: { in: all } }, data: { locationId: null } });
        await tx.insight.updateMany({ where: { tripId, locationId: { in: all } }, data: { locationId: null } });
        await tx.location.deleteMany({ where: { tripId, id: { in: all } } });
        affected = { deletedLocationIds: all, removedEdges: before.edges.filter(edge => ids.has(edge.fromLocationId) || ids.has(edge.toLocationId)).map(edge => edge.id), relatedTasksAndPicks: 'preserved without their deleted location', includeChildren: options.includeChildren };
      } else {
        const parsed = (change.operation === 'create' ? locationFields : locationFields.partial()).parse(change.fields), proposed = { ...existing, ...parsed };
        location(parsed.parentId); orderedDates(proposed.arrivalDate, proposed.departureDate);
        let parent = proposed.parentId; const seen = new Set<string>([recordId!]);
        while (parent) { if (seen.has(parent)) throw new TripInvalid('A location cannot be nested under itself or its descendants.'); seen.add(parent); parent = before.locations.find(row => row.id === parent)?.parentId; }
        const data = dates(parsed, ['arrivalDate', 'departureDate']);
        affected = change.operation === 'create' ? await tx.location.create({ data: { ...data, id: recordId, tripId } as Prisma.LocationUncheckedCreateInput }) : await tx.location.update({ where: { id: recordId }, data: data as Prisma.LocationUncheckedUpdateInput });
      }
    } else if (change.collection === 'edges') {
      const existing = before.edges.find(row => row.id === recordId);
      if (change.operation !== 'create' && !existing) throw new TripMissing('Transit record not found in this trip.');
      if (change.operation === 'delete') {
        if (Object.keys(change.fields).length) throw new TripInvalid('Transit deletion accepts no fields.');
        affected = await tx.edge.delete({ where: { id: recordId } });
      } else {
        const parsed = (change.operation === 'create' ? edgeFields : edgeFields.partial()).parse(change.fields), proposed = { ...existing, ...parsed };
        location(proposed.fromLocationId); location(proposed.toLocationId);
        if (proposed.fromLocationId === proposed.toLocationId) throw new TripInvalid('Transit endpoints must differ.');
        const data: Record<string, unknown> = { ...parsed };
        if (parsed.modes !== undefined) data.modes = JSON.stringify(parsed.modes);
        if (proposed.preferredMode) { const modes = parsed.modes ?? JSON.parse(existing?.modes ?? '[]'); if (!Array.isArray(modes) || !modes.some(mode => mode.mode === proposed.preferredMode)) throw new TripInvalid('The preferred mode must be one of this transit record’s options.'); }
        affected = change.operation === 'create' ? await tx.edge.create({ data: { ...data, id: recordId, tripId } as Prisma.EdgeUncheckedCreateInput }) : await tx.edge.update({ where: { id: recordId }, data: data as Prisma.EdgeUncheckedUpdateInput });
      }
    } else if (change.collection === 'insights') {
      const existing = before.insights.find(row => row.id === recordId);
      if (!existing) throw new TripMissing('Insight not found in this trip.');
      const parsed = z.object({ dismissed: z.boolean() }).strict().parse(change.fields);
      affected = await tx.insight.update({ where: { id: recordId }, data: parsed });
    } else {
      const existing = before.picks.find(row => row.id === recordId);
      if (change.operation !== 'create' && !existing) throw new TripMissing('Saved option not found in this trip.');
      if (change.operation === 'promote') {
        z.object({}).strict().parse(change.fields);
        if (!existing || existing.archived) throw new TripInvalid('Restore this saved pick before promoting it.');
        location(existing.locationId);
        const fields = pickTaskFields(existing);
        const linked = existing.taskId ? before.tasks.find(row => row.id === existing.taskId) : undefined;
        if (existing.taskId && !linked) throw new TripConflict('The linked task is missing from this trip. Refresh and review the source link.');
        if (linked && linked.locationId !== existing.locationId) throw new TripConflict('The linked task has a different location. Review the pick and task before promoting again.');
        const matching = linked ?? before.tasks.find(row => row.locationId === existing.locationId && normalizePickTaskTitle(row.title) === normalizePickTaskTitle(fields.title));
        const task = matching ?? await tx.task.create({ data: { ...fields, tripId } });
        const pick = await tx.pick.update({ where: { id: recordId }, data: { taskId: task.id } });
        affected = { pick, task, reusedTask: Boolean(matching) };
      } else if (change.operation === 'deduplicate') {
        const { duplicateIds } = z.object({ duplicateIds: z.array(identity).min(1).max(100) }).strict().parse(change.fields);
        if (!existing || existing.archived || !existing.url || duplicateIds.includes(recordId) || new Set(duplicateIds).size !== duplicateIds.length) throw new TripInvalid('Choose one active keeper and distinct duplicate picks.');
        const duplicates = duplicateIds.map(id => before.picks.find(row => row.id === id));
        for (const duplicate of duplicates) {
          if (!duplicate || duplicate.archived || duplicate.url !== existing.url || duplicate.kind !== existing.kind || duplicate.locationId !== existing.locationId) throw new TripConflict('Duplicates must have the same URL, kind and location in this trip.');
          if (duplicate.taskId && duplicate.taskId !== existing.taskId) throw new TripConflict('Keep the pick with the linked task; picks linked to different tasks must remain separate.');
        }
        await tx.pick.updateMany({ where: { tripId, id: { in: duplicateIds } }, data: { archived: true } });
        affected = { keptPickId: recordId, archivedPickIds: duplicateIds, recovery: 'Original picks and task links retained; restore with archived:false.' };
      } else if (change.operation === 'delete') {
        if (Object.keys(change.fields).length) throw new TripInvalid('Saved-option deletion accepts no fields.');
        affected = await tx.pick.delete({ where: { id: recordId } });
      } else {
        const parsed = (change.operation === 'create' ? pickFields : pickFields.partial()).parse(change.fields); location(parsed.locationId);
        if (change.operation === 'create' && !parsed.archived && before.picks.some(row => !row.archived && row.url === parsed.url && row.kind === parsed.kind && row.locationId === (parsed.locationId ?? null))) throw new TripConflict('A saved pick already has this URL, kind and location. Open that pick instead of saving a duplicate.');
        affected = change.operation === 'create' ? await tx.pick.create({ data: { ...parsed, id: recordId, tripId } as Prisma.PickUncheckedCreateInput }) : await tx.pick.update({ where: { id: recordId }, data: parsed as Prisma.PickUncheckedUpdateInput });
      }
    }
    const after = await snapshot(tx, tripId), historyID = randomUUID();
    await tx.memory.create({ data: { namespace: `solis.history.${tripId}`, key: historyID, value: JSON.stringify({ source: 'solis', collection: change.collection, operation: change.operation, recordId: recordId ?? tripId, beforeFingerprint: before.fingerprint, afterFingerprint: after.fingerprint, fields: change.fields, before, affected }) } });
    return { status: 'confirmed', collection: change.collection, operation: change.operation, recordId: recordId ?? tripId, affected, historyID, ...after };
  }, { maxWait: 10_000, timeout: 20_000 });
}
