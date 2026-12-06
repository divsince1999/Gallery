import { prisma } from "./db";
import type { Prisma } from "@prisma/client";

/** Caller already holds the Event FOR UPDATE lock (including finalization). */
export async function reconcileEventCounters(eventId: string, tx: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const rows = await tx.$queryRaw<Array<{ photoCount: number; storageBytes: bigint }>>`
    UPDATE "Event" e SET
      "photoCount" = (SELECT COUNT(*)::integer FROM "Photo" p WHERE p."eventId" = e."id" AND p."status" = 'READY'),
      "storageBytes" = (SELECT COALESCE(SUM(COALESCE(p."originalSizeBytes", 0)
        + COALESCE(p."webSizeBytes", 0) + COALESCE(p."thumbSizeBytes", 0)), 0)::bigint
        FROM "Photo" p WHERE p."eventId" = e."id" AND p."status" = 'READY'),
      "updatedAt" = CURRENT_TIMESTAMP
    WHERE e."id" = ${eventId} RETURNING "photoCount", "storageBytes"
  `;
  return rows[0] ?? null;
}

/** Page callers authorize first. Owner is checked again under the event lock. */
export async function reconcileEventCountersForRead(eventId: string, ownerId?: string) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ photographerId: string }>>`
      SELECT "photographerId" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE
    `;
    if (!rows[0] || (ownerId !== undefined && rows[0].photographerId !== ownerId)) return null;
    return reconcileEventCounters(eventId, tx);
  }, { maxWait: 15000, timeout: 30000 });
}
