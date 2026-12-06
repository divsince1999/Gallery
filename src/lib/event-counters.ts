import { prisma } from "./db";
import { Prisma } from "@prisma/client";
import { trackPerformance } from "./performance-diagnostics";

type EventCounters = { photoCount: number; storageBytes: bigint };
type CounterPhoto = {
  status: string;
  originalSizeBytes: bigint | null;
  webSizeBytes: bigint | null;
  thumbSizeBytes: bigint | null;
};
const readyStorageBytes = Prisma.sql`COALESCE(SUM(COALESCE(p."originalSizeBytes", 0)
  + COALESCE(p."webSizeBytes", 0) + COALESCE(p."thumbSizeBytes", 0)), 0)::bigint`;

export function matchesReadyPhotoCounters(stored: EventCounters, photos: readonly CounterPhoto[]) {
  const zero = BigInt(0);
  let count = 0;
  let bytes = zero;
  for (const photo of photos) {
    if (photo.status !== "READY") continue;
    count++;
    bytes += (photo.originalSizeBytes ?? zero) + (photo.webSizeBytes ?? zero) + (photo.thumbSizeBytes ?? zero);
  }
  return stored.photoCount === count && stored.storageBytes === bytes;
}

/** Caller already holds the Event FOR UPDATE lock (including finalization). */
export async function reconcileEventCounters(eventId: string, tx: Pick<Prisma.TransactionClient, "$queryRaw">) {
  const rows = await tx.$queryRaw<Array<{ photoCount: number; storageBytes: bigint }>>`
    UPDATE "Event" e SET
      "photoCount" = (SELECT COUNT(*)::integer FROM "Photo" p WHERE p."eventId" = e."id" AND p."status" = 'READY'),
      "storageBytes" = (SELECT ${readyStorageBytes}
        FROM "Photo" p WHERE p."eventId" = e."id" AND p."status" = 'READY'),
      "updatedAt" = CURRENT_TIMESTAMP
    WHERE e."id" = ${eventId} RETURNING "photoCount", "storageBytes"
  `;
  return rows[0] ?? null;
}

/** An owner render's mismatch is a hint. Re-check live counters under the same lock as finalization. */
export async function repairOwnerEventCounters(eventId: string, ownerId: string) {
  const timing = trackPerformance("event-counter-repair", { eventId }, "start_transaction");
  return timing.run(() => prisma.$transaction(async (tx) => {
    timing.enter("lock_event");
    const [event] = await tx.$queryRaw<Array<EventCounters & { photographerId: string }>>`
      SELECT "photographerId", "photoCount", "storageBytes" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE
    `;
    if (!event || event.photographerId !== ownerId) return null;
    timing.enter("counter_recheck");
    const [actual] = await tx.$queryRaw<EventCounters[]>`
      SELECT COUNT(*)::integer AS "photoCount", ${readyStorageBytes} AS "storageBytes"
      FROM "Photo" p WHERE p."eventId" = ${eventId} AND p."status" = 'READY'
    `;
    let counters = actual;
    if (event.photoCount !== actual.photoCount || event.storageBytes !== actual.storageBytes) {
      timing.enter("counter_reconciliation");
      const [updated] = await tx.$queryRaw<EventCounters[]>`
        UPDATE "Event" SET "photoCount" = ${actual.photoCount}, "storageBytes" = ${actual.storageBytes},
          "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = ${eventId}
        RETURNING "photoCount", "storageBytes"
      `;
      counters = updated;
    }
    timing.enter("commit");
    return counters;
  }, { maxWait: 15000, timeout: 30000 }));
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
