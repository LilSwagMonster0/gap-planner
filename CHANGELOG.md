# CHANGELOG

## v0.1.0

First version. All three tabs functional, with a sample itinerary available via
`prisma/seed.ts`.

### Shipped

- **Map** (MapLibre + OSM raster tiles)
  - Pins for top-level country legs, status-driven colors (planned / tentative / booked / dropped)
  - Edges drawn as great-circle lines, color + dash pattern by transport mode
  - Click a pin → side panel with Overview, Cities, Stays, Visa, Money, Tasks
  - Click an edge → side panel with mode list, booking-status toggles, "Check flights now"
  - Add-location search with Mapbox-or-Nominatim geocoding
  - Nested city sub-locations under a country leg
- **Tasks**
  - Filterable by category / status / priority
  - QuickAdd with `/category` parsing (e.g. `/visa Egypt research single-entry rules`)
  - Inline expand for notes, status, priority, due date, location link
  - Per-person check-off + per-person spend for shared trips
- **Chat**
  - Three-agent topology: Compass (planner) + Scout (web research) + Sky (flight pricing)
  - Persistent ChatSession + Message tables; sidebar lists sessions, click to restore history
  - Tool calls render inline as collapsible cards with running/ok/error states
  - Streaming responses via SSE
  - Three-namespace memory: `user`, `trip`, `session:<id>`
  - Compass edits the plan directly via tools (add/update/remove location, add edge,
    add task, query_scout, query_sky, read/write memory, validate_plan, …)
  - Auto-titles new sessions from the first message
- **Cross-tab**
  - `cmd+k` command palette with go-to + quick-add actions
  - "Highlight on map" from a task → cross-tab highlight via Zustand
- **Gate** (deployment)
  - Optional PIN perimeter for remote (Cloudflare-fronted) traffic; loopback/LAN open

### Deferred

- **Drag-pin reorder on the map**: API route is wired (`POST /api/locations/reorder`); the UI uses Compass + the side panel for now.
- **Background flight polling**: `POST /api/flights/check` exists and writes `flightHistory`; not yet on a schedule.
- **Date-conflict overlay banner**: validation runs (Compass `validate_plan`) but doesn't yet render a red glow on conflicting pins.
- **Real Workaway / Hostelworld**: no public APIs. Compass + Scout summarize from web search; paste URLs to save listings.
- **Photo grid auto-fill**: wired to `Location.photos`; not auto-fired on location add.
- **Mobile native bottom-sheet** for the side panel (current drawer already works at mobile widths).
- **Real Mapbox vector tiles**: see DECISIONS D1.
- **Multi-trip UI**: the schema allows many trips; the UI assumes one active trip.
