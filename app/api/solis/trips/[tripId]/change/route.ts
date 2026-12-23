import { changeScopedTrip } from '@/lib/solis-trip';
import { readSolisBody, solisRoute } from '@/lib/solis-route';
export const runtime = 'nodejs';
type Context = { params: Promise<{ tripId: string }> };
export function POST(request: Request, context: Context) { return solisRoute(request, async () => changeScopedTrip((await context.params).tripId, await readSolisBody(request))); }
