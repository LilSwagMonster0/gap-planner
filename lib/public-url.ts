// The public base URL invite links are built from. Co-pilots type this into
// their browser, so when you deploy behind a public hostname it MUST be that
// hostname — not localhost — or invite links won't resolve off-machine.
//
// Set it with PUBLIC_BASE_URL (server) or NEXT_PUBLIC_BASE_URL. NEXT_PUBLIC_*
// is inlined at BUILD time, so export it before `npm run build`, not just
// before `npm start`, if you want the browser "copy link" button to produce a
// public URL. The default below is fine for local development.

const FALLBACK = "http://localhost:7700";

export function publicBaseUrl(): string {
  // Server-only env first (lets ops point at a staging tunnel without
  // exposing it to the browser); then the public env; then the safe default.
  const raw =
    process.env.PUBLIC_BASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_BASE_URL?.trim() ||
    FALLBACK;
  return raw.replace(/\/$/, "");
}

export function inviteUrl(token: string): string {
  return `${publicBaseUrl()}/join/${token}`;
}
