// Owner identity for the single-owner deployment.
//
// The planner is owner + invited co-pilots: the owner is whoever runs the
// instance. Set these in your environment so assignments, roster and
// attachments attribute owner actions to the right identity:
//
//   OWNER_EMAIL             the owner's email (server-side)
//   OWNER_NAME              the owner's display name (server-side)
//   NEXT_PUBLIC_OWNER_EMAIL same email, exposed to the browser bundle so the
//                           Tasks UI can label the owner's own check-offs.
//                           NEXT_PUBLIC_* is inlined at build time.
//
// Defaults are placeholders — no real address is baked into the source.

export const OWNER_EMAIL = (process.env.OWNER_EMAIL || "owner@example.com").trim().toLowerCase();
export const OWNER_NAME = (process.env.OWNER_NAME || "Owner").trim();
