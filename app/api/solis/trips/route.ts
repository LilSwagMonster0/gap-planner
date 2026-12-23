import { createScopedTrip, listScopedTrips } from '@/lib/solis-trip';
import { readSolisBody, solisRoute } from '@/lib/solis-route';
export const runtime = 'nodejs';
export function GET(request: Request) { return solisRoute(request, listScopedTrips); }
export function POST(request: Request) { return solisRoute(request, async () => createScopedTrip(await readSolisBody(request))); }
