# Sky feed wiring — source checkpoint, 2026-10-17

This replaces the October 12 proposal. Its assertions that all feed keys were
missing and its proposed Gemini/browser wiring are not a current runtime
diagnosis or an activation instruction. No credentials or live feeds were inspected
for this checkpoint.

## Implemented path

`lib/agents/sky.ts::runSkyStream` is a deterministic fare pipeline. It resolves
places, queries configured structured feeds and distinguishes an observed fare,
a typical-price research range, and a gap with no fare data. A Google Flights
link with a zero placeholder price is not a fare quote.

| Environment name | Source behavior |
|---|---|
| `SERPAPI_KEY` | Google Flights structured results and price insights when configured. |
| `DUFFEL_API_KEY` | Place lookup; fare offers only when the value starts with `duffel_live`. A test token does not provide real bookable quotes. |
| `KIWI_TEQUILA_API_KEY` | Optional Kiwi feed. |
| `SKY_FLIGHT_TEAM` | Gates optional flight-team enrichment when a structured feed is available. |

`DUFFEL_TOKEN` and `KIWI/TEQUILA_API_KEY` in the old proposal were incorrect
configuration names. This table describes code, not which secrets are present
or whether a provider currently works. The optional flight team is separate
from the base deterministic pipeline; this update does not add a Gemini call,
browser scraper, provider request or model change.

## Remaining verification

Provider availability, coverage for the requested travel date, and genuine
live Duffel access require separately approved runtime checks. A configured
variable alone cannot establish those facts. Typical ranges remain labelled
research; missing data must remain a gap rather than an invented price.

See [TESTING.md](../TESTING.md) for offline perimeter checks and their limits.
Sky/Compass end-to-end coverage remains incomplete. The earlier speculative
pricing, key-status and proposed-browser claims are intentionally not retained
as operating instructions.
