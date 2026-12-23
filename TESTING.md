# Testing

## Type + lint

```bash
npm run typecheck    # tsc --noEmit
npm run lint         # next lint
```

## Smoke test (Playwright)

`tests/smoke.spec.ts` checks the root redirect, that all three tabs render, and
a few API contracts. It needs the app buildable and a database.

```bash
npx prisma db push        # ensure a dev.db exists
npx tsx prisma/seed.ts     # optional sample data
npx playwright install     # first run only — downloads browsers
npx playwright test
```

The Playwright config can either reuse an app already running on port 7700 or
start one itself (see `playwright.config.ts`). It uses whatever `DATABASE_URL`
points at, so run it against a disposable dev DB, not a database with data you
care about.
