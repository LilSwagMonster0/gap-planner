import { timingSafeEqual } from 'node:crypto';

/** Separate explicit credential for owner-service calls; no member or active-trip fallback. */
export function solisOwnerAuthorized(request: Request): boolean {
  const configured = process.env.SOLIS_OWNER_TOKEN;
  if (!configured || configured.length < 32) return false;
  const header = request.headers.get('authorization') ?? '';
  if (!header.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice(7)), expected = Buffer.from(configured);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
