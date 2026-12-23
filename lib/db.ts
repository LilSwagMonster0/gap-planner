import { PrismaClient } from "@prisma/client";

// Reuse a single client across hot-reloads in dev to avoid exhausting connections.
declare global {
  // eslint-disable-next-line no-var
  var prismaClient: PrismaClient | undefined;
}

// Prisma reads DATABASE_URL (declared in prisma/schema.prisma). A relative
// SQLite URL like file:./dev.db resolves relative to the schema directory, so
// the Prisma CLI (db push / seed) and the client open the same file.
export const prisma =
  global.prismaClient ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") global.prismaClient = prisma;
