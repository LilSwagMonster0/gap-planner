# Solis owner integration

This additive API reads and updates the existing Prisma trip records. It does not use or change the application's global active-trip selection. Changes in this checkout are not deployed.

Configure `SOLIS_OWNER_TOKEN` on the Gap server with a private value of at least 32 characters. Configure the matching Bearer token in the Solis owner service's Gap connection. No credential is stored in this repository. Both middleware and the route validate the token; member cookies do not authorize this owner API.

- `GET /api/solis/trips`: trip list.
- `POST /api/solis/trips`: create a trip without switching the active trip. Required `name`, `startDate`, `endDate`; optional stable `id`, `budgetUsd`, `notes`, `seedNotes`.
- `GET /api/solis/trips/{tripId}`: one trip, its locations, tasks and assignments, transit records, saved picks, redacted members, insights, snapshot fingerprint, and the last 50 Solis API changes.
- `POST /api/solis/trips/{tripId}/change`: `{collection, operation, recordId, expectedFingerprint, fields}`. Collections are `trip`, `locations`, `tasks`, `edges`, `picks`. Operations are `create`, `update`, `delete`; the trip collection supports metadata update. Supply a stable `recordId` for new child records to make source inspection after a lost receipt straightforward.

Field schemas are defined in `lib/solis-trip.ts`. Mutations compare the complete reviewed trip fingerprint inside the same database transaction as the write. Stale snapshots return 409. Related locations must belong to that trip; nesting cycles and reversed date ranges are rejected. The history records the source snapshot, exact fields and resulting identity.

Deleting a location requires `fields: {includeChildren: true}`. It deletes that location and descendants and their incident transit records. Associated tasks and saved picks remain, with their deleted location cleared. The Solis review must show these effects. Task deletion also clears pick links to that task. Deleting a saved pick does not delete its companion task.

Unknown execution errors return 502 because a missing response cannot establish the source outcome. Solis must retain its uncertain operation and inspect the source before requesting a new action. No source mutations have been exercised against live trip data during implementation. Local fixture verification and final build evidence remain pending.
