# Gap Year Planner

A single-user trip planner for long, multi-leg journeys (a gap year, a
round-the-world, a long sabbatical). Three tabs — **Map**, **Tasks**, **Chat** —
backed by a small multi-agent assistant.

- **Map** — country legs and nested city pins on a MapLibre map, with
  great-circle transit lines (flight / bus / train / ferry / hitchhike),
  status colors, and a per-location deep-dive (stays, visa, money, safety).
- **Tasks** — visas, vaccines, gear, bookings; filter by category / status /
  priority, with quick `/category` add and per-person check-off for trips you
  share with co-pilots.
- **Chat** — a three-agent assistant:
  - **Compass** — the planner you talk to; edits the plan via tools.
  - **Scout** — stateless web research (visa rules, weather, hostels, costs).
  - **Sky** — stateless flight pricing (structured fares, never invented).

Stack: Next.js 15 (App Router) · React 19 · TypeScript · Prisma + SQLite ·
Tailwind · MapLibre · TanStack Query · Zustand.

## Run it

```bash
npm install
cp .env.example .env            # then fill in what you want (all optional except DATABASE_URL)
npx prisma db push              # create the SQLite dev.db
npx tsx prisma/seed.ts          # optional: load the sample itinerary
npm run dev                     # http://localhost:7700
```

Open http://localhost:7700. The Map and Tasks tabs work with zero configuration.
The Chat tab needs an Anthropic path (see below).

## The chat agents

Chat routes through the **Claude Code CLI** if it's installed on the machine
(`claude` on your PATH). This is a deliberate choice so the app uses a local
CLI/subscription rather than metered API billing — see
`lib/agents/anthropic-client.ts`. Without the CLI installed, the chat tab still
loads but Compass/Scout return a clear "unavailable" message; the rest of the
app is unaffected.

## Optional keys

Everything here is optional — the app degrades gracefully without each one.

| Key | What it adds when set |
|---|---|
| `MAPBOX_TOKEN` | Mapbox geocoding for Add-Location (else free OSM Nominatim) |
| `TAVILY_API_KEY` | Web search for Scout (else general-knowledge + verify links) |
| `SERPAPI_KEY` | Structured Google Flights fares for Sky |
| `DUFFEL_API_KEY` | Airline metadata; real fares only with a `duffel_live` token |
| `KIWI_TEQUILA_API_KEY` | A second fare source for cross-validation |

With no fare source, Sky returns the Google Flights deep-link and never invents
a price.

## Scripts

```bash
npm run dev          # dev server on :7700
npm run build        # production build
npm start            # serve the production build
npm run typecheck    # tsc --noEmit
npm run lint         # next lint
npm run db:push      # prisma db push
npm run db:seed      # load the sample itinerary
npm run db:studio    # prisma studio
npx playwright test  # smoke test (needs the app buildable + a DB)
```

## Database

SQLite at `prisma/dev.db` (schema in `prisma/schema.prisma`). To reset local
dev data:

```bash
rm -f prisma/dev.db
npx prisma db push
npx tsx prisma/seed.ts
```

## Sharing a trip (co-pilots)

The owner (whoever runs the instance — set `OWNER_EMAIL` / `OWNER_NAME`) can
invite co-pilots to a trip. Each invite mints a `/join/<token>` link that scopes
that person to edit **only** that trip. When the app is exposed on a public
hostname, set `GAP_PIN` to require a PIN from remote visitors; loopback and LAN
callers are never gated. See `DECISIONS.md` for the gate design.

## Notes

- Three-agent topology: you only ever talk to Compass. Scout and Sky are
  stateless tools that return data and stop — no recursion.
- Deferred / rough edges are listed in `CHANGELOG.md` and `DECISIONS.md`.
