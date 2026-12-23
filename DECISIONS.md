# Decisions made during the v1 build

These are the non-obvious calls. Each can be revisited.

## D1 — MapLibre + OSM raster tiles, not Mapbox

The original spec called for Mapbox GL JS. Switched to `maplibre-gl` + free
OpenStreetMap raster tiles to drop the requires-a-token friction. `react-map-gl`'s
`/maplibre` adapter is API-compatible at the React level, so swapping back to
Mapbox vector tiles later is one config change in `components/map/WorldMap.tsx`
(replace `MAP_STYLE` and add the token). Trade-off: raster tiles look slightly
less smooth at zoom transitions, which is fine for a single-user planning app.

## D2 — `npm`, not `pnpm`

Stayed on plain `npm` to keep setup friction-free. Only the README run-sheet
cares.

## D3 — SQLite with a single active Trip

The schema supports multiple trips, but the seed and UI assume one active trip.
The trip API auto-creates one if none exists. Multi-trip is a future feature,
not blocking for v1.

## D4 — String columns for enums

SQLite has no native enums. Enums in `lib/types.ts` are TypeScript const tuples
paired with Zod for runtime validation — the standard Prisma + SQLite pattern.

## D5 — Compass tools call Prisma directly

The Compass agent (`lib/agents/tools.ts`) mutates via Prisma inside
`runCompassTool` rather than looping back through the REST API: it avoids a
localhost round-trip while streaming and keeps the agent path atomic. The one
exception is geocoding, which loops back through `/api/geocode` because that
route already encapsulates the Mapbox-vs-Nominatim choice.

## D6 — SSE tool-call streaming, not the AI SDK's `streamText`

The chat route uses `@anthropic-ai/sdk` directly with a custom SSE protocol
rather than the Vercel AI SDK's tool-call streaming, because the SDK's
abstraction didn't expose running/ok/error states in the shape the "tool cards
appear inline as they fire" UX needs. Direct control over the event stream was
worth the extra code.

## D7 — Sky never invents a fare

If no structured fare source returns a price, Sky hands back the Google Flights
deep-link rather than a made-up number. This is the explicit "don't hallucinate
flight prices" rule, enforced in both the prompt and the pipeline.

## D8 — Memory namespaces seeded with user facts on first run

`prisma/seed.ts` can populate the `user` memory namespace with a few facts about
the traveler (interests, tone, etc.). When Compass starts a session,
`loadCompassContext()` reads `user` + `trip` + `session:<id>` and prepends them,
so a new chat opens already grounded. Replace the sample facts with your own, or
let Compass learn them in chat.

## D9 — No real-time WebSockets for v1

Compass tool calls return `sideEffects: [{kind, id}]` which the chat UI uses to
trigger TanStack Query invalidations on `["trip"]`, `["tasks"]`, etc. Tab-swap
to the map → fresh data. A real WebSocket is overkill for a single-user app.

## D10 — Smart-tasks are Compass-suggested, not auto-created

The location API doesn't auto-create tasks. `lib/smart-tasks.ts` exports
`autoTasksForCountry()` and `suggestionsForLeg()` so Compass can *offer* ("want
me to add the yellow-fever vaccine task?") rather than silently mutate the task
list. The same helpers can be wired into the location-create endpoint if you
want auto-fire behavior.

## D11 — Compass proactive behaviors are code-first, agent-second

The proactive features keep the expensive part (LLM calls) out of any loop:

- **Needs engine** (`lib/agents/needs-engine.ts`): a deterministic checklist
  audit (visa/entry, vaccines, insurance, transit booking windows, lodging,
  gear) over every leg. Gaps are injected into Compass's auto-loaded plan doc as
  `[NEEDS AUDIT]`; task creation runs via `runNeedsSweep()`. Dedupe is absolute:
  a normalized title that already exists for a location — including DONE — is
  never re-added. `add_task` carries the same dedupe.
- **Sweep** (`lib/agents/sweep.ts` + `POST /api/compass/sweep`): needs engine +
  route audit + activity scout, guarded by a 24h cooldown (persisted in trip
  memory), an in-process lock, and a throttled auto-trigger on the insights
  poll. `{force:true}` bypasses the cooldown for the explicit UI button. The
  sweep spends zero LLM tokens — needs are pure code, activities are web search.
- **Route geometry** (`lib/agents/route-geometry.ts`): great-circle length of
  the current order vs a nearest-neighbor + 2-opt order. A "zigzag" (≥15% and
  ≥100km savings on ≥4 stops) surfaces as a suggestion; Compass proposes and
  never calls `reorder_locations` without an explicit yes.
- **Activity scout** (`lib/agents/activity-scout.ts` + `save_pick`): ≤5 active
  ACTIVITY picks per location, ≤1 scout per location per 48h. Picks carry no
  auto-task — you promote them on the Research tab.
- **Inquisitive** (prompt only): at most one preference question per reply,
  answers persisted to the `user` memory namespace and reused later.

## D12 — PIN perimeter, and `:7700` serves a production build

When the app is exposed on a public hostname (e.g. behind a reverse proxy or
tunnel) with no auth in front, every route would answer the open internet.
`lib/pin.ts` + `middleware.ts` add a PIN gate:

- The PIN comes from the environment (`GAP_PIN`, then `AURORA_PIN`, then
  `SOL_PIN`). No PIN file is read. Rotating the env value + restart takes effect
  immediately.
- The session cookie is `gp_sid = HMAC-SHA256(pin, "gap-owner-session-v2")` —
  derived from the PIN so it self-invalidates on rotation with no server-side
  store.
- "Remote" is detected from Cloudflare headers (`cf-ray` / `cf-connecting-ip`)
  only, so loopback and plain-LAN callers stay open on purpose and the app's own
  server-side fetches keep working. If you front the app with something other
  than Cloudflare, adjust `isRemote()` in `lib/pin.ts`.
- Invited members aren't locked out: `/join/<token>` mints `gp_sid` alongside
  the `gp_member` cookie, and middleware silently upgrades a navigation that
  carries only `gp_member` by rewriting it through `/join/<token>` (the one
  place that validates the token against Prisma). The join route never leaves
  `gp_member` set without also minting `gp_sid`, which is what makes the upgrade
  incapable of looping.
- `middleware.ts` runs on the Node runtime (`export const config = { runtime:
  "nodejs" }`) because it reads the PIN and uses `node:crypto`. It has no
  `matcher` — it runs on every path and exempts `/pin`, `/join/*` and the
  favicons in code, so no regex slip can silently unlock a route.
- `app/today/page.tsx` uses `export const dynamic = "force-dynamic"` so
  `new Date()` in a server component isn't frozen at build time.

`scripts/verify_gate.sh` asserts the gate end-to-end against a throwaway copy of
the DB on a spare port; it refuses to run on 7700.
