import { readScopedTrip } from '@/lib/solis-trip';
import { solisRoute } from '@/lib/solis-route';
export const runtime = 'nodejs';
type Context = { params: Promise<{ tripId: string }> };
export function GET(request: Request, context: Context) { return solisRoute(request, async () => readScopedTrip((await context.params).tripId)); }
