import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { solisOwnerAuthorized } from '@/lib/solis-owner';
import { TripConflict, TripMissing, TripInvalid } from '@/lib/solis-trip';

export async function solisRoute(request: Request, work: () => Promise<unknown>) {
  if (!solisOwnerAuthorized(request)) return NextResponse.json({ error: 'An explicit Solis owner credential is required.' }, { status: 401 });
  try { return NextResponse.json(await work(), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) {
    if (error instanceof TripConflict || error instanceof TripMissing || error instanceof TripInvalid) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof ZodError) return NextResponse.json({ error: 'Invalid trip fields.', issues: error.issues }, { status: 422 });
    // Unexpected failures may occur after commit while constructing a response.
    return NextResponse.json({ error: 'The trip service could not return an operation receipt. Inspect the source before retrying.' }, { status: 502 });
  }
}
export async function readSolisBody(request: Request) {
  const body = await request.text();
  if (Buffer.byteLength(body, 'utf8') > 1_000_000) throw new TripInvalid('Trip changes must be smaller than 1 MB.');
  try { return JSON.parse(body) as unknown; } catch { throw new TripInvalid('The change must contain valid JSON.'); }
}
